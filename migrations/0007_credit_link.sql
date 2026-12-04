alter table customer_move add column if not exists credit_id text;
alter table customer_move add column if not exists request_key text;
create unique index if not exists customer_move_request_key on customer_move (request_key) where request_key is not null;
