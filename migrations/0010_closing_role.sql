do $$
declare
  cname text;
begin
  for cname in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where rel.relname = 'centre_member' and con.contype = 'c' and nsp.nspname = current_schema()
  loop
    execute format('alter table centre_member drop constraint if exists %I', cname);
  end loop;
  alter table centre_member
    add constraint centre_member_role_check
    check (role in ('admin', 'employee', 'closer'));
end $$;
