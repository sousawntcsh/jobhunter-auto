
create or replace function public.release_application(
  p_application_id uuid,
  p_reason text default null
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_updated integer;
begin
  update public.applications
     set status = 'queued',
         reserved_at = null,
         send_started_at = null,
         error = null,
         updated_at = now()
   where id = p_application_id
     and status = 'reserved'
     and send_started_at is null;

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

revoke all on function public.release_application(uuid, text)
from public, anon, authenticated;

grant execute on function public.release_application(uuid, text)
to service_role;

comment on function public.release_application(uuid, text)
is 'Releases an application reserved before Gmail sending; does not consume an attempt.';
