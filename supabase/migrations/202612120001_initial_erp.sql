create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 160),
  tin text,
  currency_code text not null default 'TZS' check (currency_code = 'TZS'),
  created_at timestamptz not null default now()
);

create table public.organization_memberships (
  organization_id uuid not null references public.organizations(id),
  user_id uuid not null references auth.users(id),
  role text not null check (role in ('owner', 'admin', 'accountant', 'approver', 'viewer')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);

create index organization_memberships_user_idx
  on public.organization_memberships (user_id, organization_id);

create table public.branches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  name text not null check (length(trim(name)) between 2 and 120),
  code text not null check (length(trim(code)) between 2 and 12),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, code)
);

create table public.branch_access (
  organization_id uuid not null,
  branch_id uuid not null,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (branch_id, user_id),
  foreign key (organization_id, branch_id) references public.branches(organization_id, id),
  foreign key (organization_id, user_id) references public.organization_memberships(organization_id, user_id)
);

create index branch_access_member_idx
  on public.branch_access (organization_id, user_id);

create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  code text not null check (length(trim(code)) between 1 and 20),
  name text not null check (length(trim(name)) between 2 and 120),
  account_type text not null check (account_type in ('asset', 'liability', 'equity', 'income', 'expense')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, code)
);

create table public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  branch_id uuid not null,
  reference text not null,
  entry_date date not null,
  description text not null check (length(trim(description)) between 2 and 240),
  status text not null default 'draft' check (status in ('draft', 'posted')),
  created_by uuid not null default auth.uid() references auth.users(id),
  posted_by uuid references auth.users(id),
  posted_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, branch_id, id),
  unique (organization_id, reference),
  foreign key (organization_id, branch_id) references public.branches(organization_id, id),
  check ((status = 'draft' and posted_by is null and posted_at is null)
      or (status = 'posted' and posted_by is not null and posted_at is not null))
);

create table public.journal_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  branch_id uuid not null,
  journal_entry_id uuid not null,
  account_id uuid not null,
  debit numeric(18, 2) not null default 0 check (debit >= 0),
  credit numeric(18, 2) not null default 0 check (credit >= 0),
  created_at timestamptz not null default now(),
  foreign key (organization_id, branch_id, journal_entry_id)
    references public.journal_entries(organization_id, branch_id, id),
  foreign key (organization_id, account_id)
    references public.accounts(organization_id, id),
  check ((debit > 0 and credit = 0) or (credit > 0 and debit = 0))
);

create index journal_entries_branch_date_idx
  on public.journal_entries (organization_id, branch_id, entry_date desc);
create index journal_lines_entry_idx
  on public.journal_lines (journal_entry_id);

create table public.audit_events (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id),
  branch_id uuid,
  actor_id uuid references auth.users(id),
  entity text not null,
  entity_id text not null,
  operation text not null check (operation in ('INSERT', 'UPDATE', 'DELETE')),
  old_data jsonb,
  new_data jsonb,
  created_at timestamptz not null default now()
);

create index audit_events_org_created_idx
  on public.audit_events (organization_id, created_at desc);

create function public.is_org_member(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1
    from public.organization_memberships m
    where m.organization_id = p_organization_id
      and m.user_id = auth.uid()
      and m.active
  );
$$;

create function public.has_org_role(p_organization_id uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1
    from public.organization_memberships m
    where m.organization_id = p_organization_id
      and m.user_id = auth.uid()
      and m.active
      and m.role = any (p_roles)
  );
$$;

create function public.can_access_branch(p_organization_id uuid, p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select public.has_org_role(p_organization_id, array['owner', 'admin'])
      or exists (
        select 1
        from public.branch_access ba
        join public.organization_memberships m
          on m.organization_id = ba.organization_id and m.user_id = ba.user_id
        where ba.organization_id = p_organization_id
          and ba.branch_id = p_branch_id
          and ba.user_id = auth.uid()
          and m.active
      );
$$;

create function public.can_edit_journal(p_entry_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1
    from public.journal_entries e
    where e.id = p_entry_id
      and e.status = 'draft'
      and public.can_access_branch(e.organization_id, e.branch_id)
      and public.has_org_role(e.organization_id, array['owner', 'admin', 'accountant'])
  );
$$;

create function public.create_organization(p_name text, p_tin text default null)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  new_organization_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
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

create function public.grant_organization_access(
  p_organization_id uuid,
  p_user_id uuid,
  p_role text,
  p_branch_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if not public.has_org_role(p_organization_id, array['owner', 'admin']) then
    raise exception 'Only organization owners and admins can grant access';
  end if;
  if p_role not in ('owner', 'admin', 'accountant', 'approver', 'viewer') then
    raise exception 'Invalid organization role';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'You cannot change your own organization access';
  end if;
  if p_role in ('owner', 'admin')
     and not public.has_org_role(p_organization_id, array['owner']) then
    raise exception 'Only an owner can grant owner or admin access';
  end if;
  if exists (
    select 1
    from public.organization_memberships m
    where m.organization_id = p_organization_id
      and m.user_id = p_user_id
      and m.role in ('owner', 'admin')
  ) and not public.has_org_role(p_organization_id, array['owner']) then
    raise exception 'Only an owner can change an owner or admin access';
  end if;
  if p_branch_id is null or not exists (
    select 1 from public.branches b
    where b.id = p_branch_id and b.organization_id = p_organization_id and b.active
  ) then
    raise exception 'Choose an active branch in this organization';
  end if;

  insert into public.organization_memberships (organization_id, user_id, role, active)
  values (p_organization_id, p_user_id, p_role, true)
  on conflict (organization_id, user_id)
  do update set role = excluded.role, active = true;

  insert into public.branch_access (organization_id, branch_id, user_id)
  values (p_organization_id, p_branch_id, p_user_id)
  on conflict (branch_id, user_id) do nothing;
end;
$$;

create function public.save_journal_draft(
  p_organization_id uuid,
  p_branch_id uuid,
  p_reference text,
  p_entry_date date,
  p_description text,
  p_lines jsonb
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  new_entry_id uuid;
  line_item jsonb;
  line_account_id uuid;
  line_debit numeric(18, 2);
  line_credit numeric(18, 2);
  line_count integer := 0;
  final_reference text;
begin
  if not public.has_org_role(p_organization_id, array['owner', 'admin', 'accountant'])
     or not public.can_access_branch(p_organization_id, p_branch_id) then
    raise exception 'You do not have permission to create entries in this branch';
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 2 then
    raise exception 'A journal must contain at least two lines';
  end if;
  if length(trim(coalesce(p_description, ''))) < 2 then
    raise exception 'Description must contain at least two characters';
  end if;

  final_reference := coalesce(
    nullif(trim(p_reference), ''),
    'JE-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))
  );

  insert into public.journal_entries (
    organization_id, branch_id, reference, entry_date, description
  )
  values (
    p_organization_id, p_branch_id, final_reference, p_entry_date, trim(p_description)
  )
  returning id into new_entry_id;

  for line_item in select value from jsonb_array_elements(p_lines)
  loop
    line_account_id := (line_item->>'account_id')::uuid;
    line_debit := coalesce(nullif(line_item->>'debit', '')::numeric, 0);
    line_credit := coalesce(nullif(line_item->>'credit', '')::numeric, 0);
    if not exists (
      select 1 from public.accounts a
      where a.id = line_account_id
        and a.organization_id = p_organization_id
        and a.active
    ) then
      raise exception 'A journal line references an unavailable account';
    end if;
    insert into public.journal_lines (
      organization_id, branch_id, journal_entry_id, account_id, debit, credit
    )
    values (
      p_organization_id, p_branch_id, new_entry_id, line_account_id, line_debit, line_credit
    );
    line_count := line_count + 1;
  end loop;

  if line_count < 2 then
    raise exception 'A journal must contain at least two lines';
  end if;
  return new_entry_id;
end;
$$;

create function public.post_journal_entry(p_entry_id uuid)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  journal public.journal_entries%rowtype;
  debit_total numeric(18, 2);
  credit_total numeric(18, 2);
  line_count integer;
begin
  select * into journal
  from public.journal_entries
  where id = p_entry_id
  for update;
  if not found then
    raise exception 'Journal entry not found';
  end if;
  if not public.has_org_role(journal.organization_id, array['owner', 'admin', 'approver'])
     or not public.can_access_branch(journal.organization_id, journal.branch_id) then
    raise exception 'You do not have permission to post this journal';
  end if;
  if journal.status <> 'draft' then
    raise exception 'Only draft journals can be posted';
  end if;
  if public.has_org_role(journal.organization_id, array['approver'])
     and not public.has_org_role(journal.organization_id, array['owner', 'admin'])
     and journal.created_by = auth.uid() then
    raise exception 'An approver cannot post their own journal';
  end if;

  select count(*), coalesce(sum(debit), 0), coalesce(sum(credit), 0)
    into line_count, debit_total, credit_total
  from public.journal_lines
  where journal_entry_id = p_entry_id;
  if line_count < 2 or debit_total = 0 or debit_total <> credit_total then
    raise exception 'Journal must have at least two lines and equal non-zero debits and credits';
  end if;

  update public.journal_entries
  set status = 'posted', posted_by = auth.uid(), posted_at = now()
  where id = p_entry_id;
  return p_entry_id;
end;
$$;

create function public.lock_draft_journal_line()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  entry_status text;
begin
  select e.status into entry_status
  from public.journal_entries e
  where e.id = new.journal_entry_id
  for update;

  if entry_status is distinct from 'draft' then
    raise exception 'Journal lines can only be changed while the entry is a draft';
  end if;
  return new;
end;
$$;

create function public.record_audit_event()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  row_data jsonb;
  prior_data jsonb;
  target_org_id uuid;
  target_branch_id uuid;
  target_id text;
begin
  if tg_op = 'DELETE' then
    row_data := to_jsonb(old);
    prior_data := row_data;
  else
    row_data := to_jsonb(new);
    prior_data := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  end if;

  if tg_table_name = 'organizations' then
    target_org_id := (row_data->>'id')::uuid;
  else
    target_org_id := (row_data->>'organization_id')::uuid;
  end if;
  if tg_table_name = 'branches' then
    target_branch_id := (row_data->>'id')::uuid;
  else
    target_branch_id := nullif(row_data->>'branch_id', '')::uuid;
  end if;
  target_id := coalesce(row_data->>'id', row_data->>'user_id');

  insert into public.audit_events (
    organization_id, branch_id, actor_id, entity, entity_id, operation, old_data, new_data
  )
  values (
    target_org_id, target_branch_id, auth.uid(), tg_table_name, target_id,
    tg_op, prior_data, case when tg_op = 'DELETE' then null else row_data end
  );

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create trigger organizations_audit after insert or update or delete on public.organizations
  for each row execute function public.record_audit_event();
create trigger organization_memberships_audit after insert or update or delete on public.organization_memberships
  for each row execute function public.record_audit_event();
create trigger branches_audit after insert or update or delete on public.branches
  for each row execute function public.record_audit_event();
create trigger branch_access_audit after insert or update or delete on public.branch_access
  for each row execute function public.record_audit_event();
create trigger accounts_audit after insert or update or delete on public.accounts
  for each row execute function public.record_audit_event();
create trigger journal_entries_audit after insert or update or delete on public.journal_entries
  for each row execute function public.record_audit_event();
create trigger journal_lines_audit after insert or update or delete on public.journal_lines
  for each row execute function public.record_audit_event();
create trigger journal_lines_lock_draft before insert or update on public.journal_lines
  for each row execute function public.lock_draft_journal_line();

alter table public.organizations enable row level security;
alter table public.organization_memberships enable row level security;
alter table public.branches enable row level security;
alter table public.branch_access enable row level security;
alter table public.accounts enable row level security;
alter table public.journal_entries enable row level security;
alter table public.journal_lines enable row level security;
alter table public.audit_events enable row level security;

create policy "organization members can read their organizations"
  on public.organizations for select to authenticated
  using (public.is_org_member(id));
create policy "members can read their own membership"
  on public.organization_memberships for select to authenticated
  using (user_id = auth.uid() or public.has_org_role(organization_id, array['owner', 'admin']));
create policy "members can read their branch grants"
  on public.branch_access for select to authenticated
  using (user_id = auth.uid() or public.has_org_role(organization_id, array['owner', 'admin']));

create policy "members can read accessible branches"
  on public.branches for select to authenticated
  using (public.can_access_branch(organization_id, id));
create policy "organization managers can create branches"
  on public.branches for insert to authenticated
  with check (public.has_org_role(organization_id, array['owner', 'admin']));
create policy "organization managers can update branches"
  on public.branches for update to authenticated
  using (public.has_org_role(organization_id, array['owner', 'admin']))
  with check (public.has_org_role(organization_id, array['owner', 'admin']));

create policy "organization members can read accounts"
  on public.accounts for select to authenticated
  using (public.is_org_member(organization_id));
create policy "accountants and managers can create accounts"
  on public.accounts for insert to authenticated
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant']));
create policy "accountants and managers can update accounts"
  on public.accounts for update to authenticated
  using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant']))
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant']));

create policy "members can read entries in accessible branches"
  on public.journal_entries for select to authenticated
  using (public.can_access_branch(organization_id, branch_id));
create policy "accountants can create draft entries"
  on public.journal_entries for insert to authenticated
  with check (
    status = 'draft' and created_by = auth.uid()
    and public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    and public.can_access_branch(organization_id, branch_id)
  );
create policy "accountants can update draft entries"
  on public.journal_entries for update to authenticated
  using (
    status = 'draft'
    and created_by = auth.uid()
    and public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    and public.can_access_branch(organization_id, branch_id)
  )
  with check (
    status = 'draft'
    and created_by = auth.uid()
    and public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    and public.can_access_branch(organization_id, branch_id)
  );

create policy "members can read lines in accessible branches"
  on public.journal_lines for select to authenticated
  using (public.can_access_branch(organization_id, branch_id));
create policy "accountants can create lines for draft entries"
  on public.journal_lines for insert to authenticated
  with check (public.can_edit_journal(journal_entry_id));
create policy "accountants can update lines for draft entries"
  on public.journal_lines for update to authenticated
  using (public.can_edit_journal(journal_entry_id))
  with check (public.can_edit_journal(journal_entry_id));

create policy "members can read organization audit records"
  on public.audit_events for select to authenticated
  using (
    (branch_id is null and public.is_org_member(organization_id))
    or public.can_access_branch(organization_id, branch_id)
  );

revoke all on public.organizations, public.organization_memberships, public.branches,
  public.branch_access, public.accounts, public.journal_entries, public.journal_lines,
  public.audit_events from anon, authenticated;
grant select on public.organizations, public.organization_memberships, public.branches,
  public.branch_access, public.accounts, public.journal_entries, public.journal_lines,
  public.audit_events to authenticated;
grant insert, update on public.branches, public.accounts, public.journal_entries,
  public.journal_lines to authenticated;

revoke all on function public.is_org_member(uuid) from public, anon;
revoke all on function public.has_org_role(uuid, text[]) from public, anon;
revoke all on function public.can_access_branch(uuid, uuid) from public, anon;
revoke all on function public.can_edit_journal(uuid) from public, anon;
revoke all on function public.create_organization(text, text) from public, anon;
revoke all on function public.grant_organization_access(uuid, uuid, text, uuid) from public, anon;
revoke all on function public.save_journal_draft(uuid, uuid, text, date, text, jsonb) from public, anon;
revoke all on function public.post_journal_entry(uuid) from public, anon;
revoke all on function public.lock_draft_journal_line() from public, anon, authenticated;
revoke all on function public.record_audit_event() from public, anon, authenticated;

grant execute on function public.is_org_member(uuid) to authenticated;
grant execute on function public.has_org_role(uuid, text[]) to authenticated;
grant execute on function public.can_access_branch(uuid, uuid) to authenticated;
grant execute on function public.can_edit_journal(uuid) to authenticated;
grant execute on function public.create_organization(text, text) to authenticated;
grant execute on function public.grant_organization_access(uuid, uuid, text, uuid) to authenticated;
grant execute on function public.save_journal_draft(uuid, uuid, text, date, text, jsonb) to authenticated;
grant execute on function public.post_journal_entry(uuid) to authenticated;
