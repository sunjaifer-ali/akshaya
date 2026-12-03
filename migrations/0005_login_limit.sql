create table if not exists login_limit (
  choice text not null,
  ip text not null,
  failures integer not null default 0,
  window_start timestamptz not null default now(),
  cooldown_until timestamptz,
  primary key (choice, ip)
);
