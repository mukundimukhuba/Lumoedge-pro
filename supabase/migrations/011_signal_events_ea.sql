-- Directions → calendar: attach mentor EA to signal_events.
-- Safe to re-run.

alter table public.signal_events
  add column if not exists ea_id text,
  add column if not exists ea_name text;

create index if not exists signal_events_ea_id_idx
  on public.signal_events (ea_id)
  where ea_id is not null and length(trim(ea_id)) > 0;

comment on column public.signal_events.ea_id is
  'Mentor EA (managed_eas.id) this direction is published under.';
comment on column public.signal_events.ea_name is
  'Snapshot of EA name at publish time for calendar display.';
