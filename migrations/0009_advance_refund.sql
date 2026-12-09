alter table customer_advance add column if not exists refunded_on date;
alter table customer_advance add column if not exists refund_note text not null default '';
alter table customer_advance add column if not exists refund_staff text not null default '';
alter table customer_advance add column if not exists request_key text;
create unique index if not exists customer_advance_request_key on customer_advance (request_key) where request_key is not null;
