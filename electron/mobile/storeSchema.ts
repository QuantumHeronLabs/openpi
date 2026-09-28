export const MOBILE_STORE_SCHEMA = `
  create table if not exists mobile_meta (key text primary key, value text not null);
  create table if not exists mobile_devices (
    device_id text primary key, display_name text not null, credential_hash text not null,
    scopes_json text not null, created_at text not null, last_seen_at text, revoked_at text
  );
  create table if not exists mobile_approval_keys (
    device_id text primary key,
    key_id text not null,
    public_key text not null,
    registered_at text not null,
    foreign key(device_id) references mobile_devices(device_id) on delete cascade
  );
  create table if not exists mobile_scope_upgrade_keys (
    device_id text primary key,
    key_id text not null,
    public_key text not null,
    registered_at text not null,
    foreign key(device_id) references mobile_devices(device_id) on delete cascade
  );
  create table if not exists mobile_tickets (
    ticket_hash text primary key, expires_at integer not null
  );
  create table if not exists mobile_projects (
    project_id text primary key, workspace_path text not null unique, display_name text not null
  );
  create table if not exists mobile_workspace_resources (
    resource_id text primary key,
    project_id text not null,
    origin text not null check(origin in ('local','ssh_workspace','persistent_runner')),
    target_path text not null,
    display_path text not null,
    kind text not null check(kind in ('file','directory')),
    size integer,
    revision text,
    updated_at integer not null,
    unique(project_id, target_path),
    foreign key(project_id) references mobile_projects(project_id) on delete cascade
  );
  create index if not exists mobile_workspace_resources_project_updated
    on mobile_workspace_resources(project_id, updated_at desc);
  create table if not exists mobile_workspace_resource_reads (
    device_id text not null,
    project_id text not null,
    resource_id text not null,
    revision text not null,
    read_at integer not null,
    primary key(device_id, resource_id),
    foreign key(device_id) references mobile_devices(device_id) on delete cascade,
    foreign key(project_id) references mobile_projects(project_id) on delete cascade,
    foreign key(resource_id) references mobile_workspace_resources(resource_id) on delete cascade
  );
  create index if not exists mobile_workspace_resource_reads_project_device
    on mobile_workspace_resource_reads(project_id, device_id, read_at desc);
  create table if not exists mobile_workspace_saves (
    receipt_id text primary key,
    device_id text not null,
    project_id text not null,
    resource_id text not null,
    begin_request_id text not null,
    commit_request_id text,
    upload_id text not null,
    display_path text not null,
    base_hash text not null,
    final_hash text not null,
    byte_count integer not null,
    binding_hash text not null,
    state text not null check(state in ('uploading','ready','committing','committed','uncertain','cancelled','expired')),
    response_json text,
    created_at integer not null,
    updated_at integer not null,
    expires_at integer not null,
    unique(device_id, begin_request_id),
    unique(device_id, commit_request_id),
    unique(upload_id),
    foreign key(device_id) references mobile_devices(device_id) on delete cascade,
    foreign key(project_id) references mobile_projects(project_id) on delete cascade
  );
  create index if not exists mobile_workspace_saves_device_state
    on mobile_workspace_saves(device_id, state, expires_at);
  create table if not exists mobile_threads (
    thread_id text primary key, project_id text not null, session_path text not null unique,
    session_id text not null, title text not null, updated_at text not null,
    mode text not null default 'ask' check(mode in ('ask','plan','goal','side')),
    parent_thread_id text,
    foreign key(project_id) references mobile_projects(project_id) on delete cascade
  );
  create table if not exists mobile_request_ledger (
    device_id text not null,
    request_id text not null,
    state text not null check(state in ('pending','completed','uncertain')),
    response_json text,
    created_at integer not null,
    expires_at integer not null,
    primary key(device_id, request_id),
    foreign key(device_id) references mobile_devices(device_id) on delete cascade
  );
  create table if not exists mobile_git_mutations (
    mutation_id text primary key,
    device_id text not null,
    request_id text not null,
    operation text not null check(operation in ('stage','unstage')),
    project_id text not null,
    expected_status_revision text not null,
    change_ids_json text not null,
    binding_hash text not null,
    state text not null check(state in ('pending','completed','uncertain')),
    response_json text,
    created_at integer not null,
    updated_at integer not null,
    expires_at integer not null,
    unique(device_id, request_id),
    foreign key(device_id) references mobile_devices(device_id) on delete cascade
  );
  create index if not exists mobile_git_mutations_device_expiry
    on mobile_git_mutations(device_id, expires_at);
  create table if not exists mobile_git_commits (
    commit_id text primary key,
    device_id text not null,
    request_id text not null,
    project_id text not null,
    expected_status_revision text not null,
    staged_set_digest text not null,
    change_ids_json text not null,
    message_hash text not null,
    binding_hash text not null,
    state text not null check(state in ('awaiting_approval','executing','completed','denied','unknown')),
    approval_id text,
    approval_expires_at text,
    response_json text,
    created_at integer not null,
    updated_at integer not null,
    expires_at integer not null,
    unique(device_id, request_id),
    foreign key(device_id) references mobile_devices(device_id) on delete cascade
  );
  create index if not exists mobile_git_commits_device_expiry
    on mobile_git_commits(device_id, expires_at);
  create table if not exists mobile_git_pushes (
    push_id text primary key,
    device_id text not null,
    request_id text not null,
    project_id text not null,
    expected_status_revision text not null,
    branch text not null,
    commit_id text not null,
    binding_hash text not null,
    state text not null check(state in ('awaiting_approval','executing','completed','rejected','denied','unknown')),
    approval_id text,
    approval_expires_at text,
    pushed_at text,
    created_at integer not null,
    updated_at integer not null,
    expires_at integer not null,
    unique(device_id, request_id),
    foreign key(device_id) references mobile_devices(device_id) on delete cascade
  );
  create index if not exists mobile_git_pushes_device_expiry
    on mobile_git_pushes(device_id, expires_at);
  create table if not exists mobile_operational_receipts (
    receipt_id text primary key,
    project_id text not null,
    thread_id text,
    at text not null,
    payload_json text not null
  );
  create index if not exists mobile_operational_receipts_project_at
    on mobile_operational_receipts(project_id, at desc);
  create index if not exists mobile_operational_receipts_thread_at
    on mobile_operational_receipts(thread_id, at desc);
  create index if not exists mobile_operational_receipts_at
    on mobile_operational_receipts(at desc);
`
