create function public.is_mfa_verified()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select coalesce((auth.jwt()->>'aal') = 'aal2', false);
$$;

create or replace function public.is_org_member(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select public.is_mfa_verified() and exists (
    select 1
    from public.organization_memberships m
    where m.organization_id = p_organization_id
      and m.user_id = auth.uid()
      and m.active
  );
$$;

create or replace function public.has_org_role(p_organization_id uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select public.is_mfa_verified() and exists (
    select 1
    from public.organization_memberships m
    where m.organization_id = p_organization_id
      and m.user_id = auth.uid()
      and m.active
      and m.role = any (p_roles)
  );
$$;

create or replace function public.can_access_branch(p_organization_id uuid, p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select public.is_mfa_verified() and (
    public.has_org_role(p_organization_id, array['owner', 'admin'])
    or exists (
      select 1
      from public.branch_access ba
      join public.organization_memberships m
        on m.organization_id = ba.organization_id and m.user_id = ba.user_id
      where ba.organization_id = p_organization_id
        and ba.branch_id = p_branch_id
        and ba.user_id = auth.uid()
        and m.active
    )
  );
$$;

create or replace function public.create_organization(p_name text, p_tin text default null)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  new_organization_id uuid;
begin
  if auth.uid() is null or not public.is_mfa_verified() then
    raise exception 'Sign in with verified multi-factor authentication first';
  end if;
  if length(trim(coalesce(p_name, ''))) < 2 or length(trim(p_name)) > 160 then
    raise exception 'Company name must be between 2 and 160 characters';
  end if;

  insert into public.organizations (name, tin)
  values (trim(p_name), nullif(trim(p_tin), ''))
  returning id into new_organization_id;

  insert into public.organization_memberships (organization_id, user_id, role)
  values (new_organization_id, auth.uid(), 'owner');

  return new_organization_id;
end;
$$;

drop policy "members can read their own membership" on public.organization_memberships;
create policy "mfa verified members can read their own membership"
  on public.organization_memberships for select to authenticated
  using (
    public.is_mfa_verified()
    and (user_id = auth.uid() or public.has_org_role(organization_id, array['owner', 'admin']))
  );

drop policy "members can read their branch grants" on public.branch_access;
create policy "mfa verified members can read their branch grants"
  on public.branch_access for select to authenticated
  using (
    public.is_mfa_verified()
    and (user_id = auth.uid() or public.has_org_role(organization_id, array['owner', 'admin']))
  );

revoke all on function public.is_mfa_verified() from public, anon;
grant execute on function public.is_mfa_verified() to authenticated;
