create extension if not exists pgcrypto;

create table if not exists public.member_roles (
  code text primary key,
  label text not null
);

insert into public.member_roles (code, label)
values
  ('admin', '관리자'),
  ('user', '사용자'),
  ('junior_board', '주니어보드')
on conflict (code) do update
set label = excluded.label;

create table if not exists public.members (
  id bigserial primary key,
  username varchar(20) not null unique,
  password_hash text not null,
  nickname varchar(6) not null unique,
  role_code text not null default 'user' references public.member_roles (code),
  invite_key_used text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.office_locations (
  id bigserial primary key,
  label text not null unique,
  address text not null,
  latitude numeric(10, 7),
  longitude numeric(10, 7),
  marker_type text not null default 'office',
  created_by_member_id bigint references public.members (id),
  created_at timestamptz not null default now()
);

create table if not exists public.admin_requests (
  id bigserial primary key,
  username varchar(20) not null,
  nickname varchar(20) not null,
  category text not null check (category = 'password_reset'),
  status text not null default 'pending' check (status in ('pending', 'done')),
  created_at timestamptz not null default now()
);

alter table public.members
  add column if not exists role_code text not null default 'user';

alter table public.members
  alter column role_code set default 'user';

alter table public.members
  add column if not exists failed_login_count integer not null default 0;

alter table public.members
  add column if not exists is_locked boolean not null default false;

alter table public.members
  add column if not exists locked_at timestamptz;

alter table public.members
  add column if not exists require_password_change boolean not null default false;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'members_role_code_fkey'
      and conrelid = 'public.members'::regclass
  ) then
    alter table public.members
      add constraint members_role_code_fkey
      foreign key (role_code) references public.member_roles (code);
  end if;
end $$;

create table if not exists public.restaurants (
  id bigserial primary key,
  name text not null,
  latitude numeric(10, 7) not null,
  longitude numeric(10, 7) not null,
  category text not null,
  main_menu text not null,
  created_by_member_id bigint not null references public.members (id),
  created_at timestamptz not null default now()
);

alter table public.restaurants
  add column if not exists created_by_member_id bigint;

alter table public.restaurants
  add column if not exists is_hidden boolean not null default false;

alter table public.restaurants
  add column if not exists registered_base_label text;

alter table public.restaurants
  add column if not exists base_distance_km numeric(8, 3);

update public.restaurants
set created_by_member_id = (
  select id from public.members order by id asc limit 1
)
where created_by_member_id is null
  and exists (select 1 from public.members);

alter table public.restaurants
  alter column created_by_member_id set not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'restaurants_created_by_member_id_fkey'
      and conrelid = 'public.restaurants'::regclass
  ) then
    alter table public.restaurants
      add constraint restaurants_created_by_member_id_fkey
      foreign key (created_by_member_id) references public.members (id);
  end if;
end $$;

create table if not exists public.restaurant_details (
  id bigserial primary key,
  restaurant_id bigint not null references public.restaurants (id) on delete cascade,
  rating numeric(2, 1) not null check (rating >= 0 and rating <= 5),
  one_line_review text not null,
  discount_info text not null,
  created_by_member_id bigint not null references public.members (id),
  created_at timestamptz not null default now()
);

create table if not exists public.restaurant_discounts (
  id bigserial primary key,
  restaurant_id bigint not null references public.restaurants (id) on delete cascade,
  discount_info text not null,
  created_by_member_id bigint not null references public.members (id),
  created_at timestamptz not null default now()
);

create index if not exists idx_restaurant_details_restaurant_id
  on public.restaurant_details (restaurant_id);
create index if not exists idx_restaurant_details_created_by_member_id
  on public.restaurant_details (created_by_member_id);
create index if not exists idx_restaurant_details_created_at
  on public.restaurant_details (created_at desc);
create index if not exists idx_restaurant_discounts_restaurant_id
  on public.restaurant_discounts (restaurant_id);
create index if not exists idx_restaurant_discounts_created_at
  on public.restaurant_discounts (created_at desc);

alter table public.restaurant_details enable row level security;
alter table public.restaurant_discounts enable row level security;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'restaurant_details'
      and policyname = 'restaurant_details_service_role_all'
  ) then
    create policy restaurant_details_service_role_all
      on public.restaurant_details
      for all
      to service_role
      using (true)
      with check (true);
  end if;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'restaurant_discounts'
      and policyname = 'restaurant_discounts_service_role_all'
  ) then
    create policy restaurant_discounts_service_role_all
      on public.restaurant_discounts
      for all
      to service_role
      using (true)
      with check (true);
  end if;
end $$;

create index if not exists idx_restaurants_created_at on public.restaurants (created_at desc);
create index if not exists idx_restaurants_category on public.restaurants (category);
create index if not exists idx_restaurants_is_hidden on public.restaurants (is_hidden);
create index if not exists idx_restaurants_registered_base_label
  on public.restaurants (registered_base_label);
create unique index if not exists idx_restaurants_unique_normalized_location
  on public.restaurants (
    (regexp_replace(lower(name), '\s+', '', 'g')),
    (round(latitude::numeric, 4)),
    (round(longitude::numeric, 4))
  );

alter table public.restaurants enable row level security;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'restaurants'
      and policyname = 'restaurants_service_role_all'
  ) then
    create policy restaurants_service_role_all
      on public.restaurants
      for all
      to service_role
      using (true)
      with check (true);
  end if;
end $$;

create index if not exists idx_members_created_at on public.members (created_at desc);
create index if not exists idx_office_locations_created_at on public.office_locations (created_at desc);
create index if not exists idx_admin_requests_created_at on public.admin_requests (created_at desc);
create index if not exists idx_admin_requests_status on public.admin_requests (status);

alter table public.member_roles enable row level security;
alter table public.members enable row level security;
alter table public.office_locations enable row level security;
alter table public.admin_requests enable row level security;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'member_roles'
      and policyname = 'member_roles_service_role_all'
  ) then
    create policy member_roles_service_role_all
      on public.member_roles
      for all
      to service_role
      using (true)
      with check (true);
  end if;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'admin_requests'
      and policyname = 'admin_requests_service_role_all'
  ) then
    create policy admin_requests_service_role_all
      on public.admin_requests
      for all
      to service_role
      using (true)
      with check (true);
  end if;
end $$;

insert into public.office_locations (
  label,
  address,
  latitude,
  longitude,
  marker_type
)
values
  ('본사', '서울특별시 강남구 테헤란로 607', 37.509576, 127.065312, 'home'),
  ('안산사업소', '경기 안산시 단원구 시화벤처로 575', 37.3344, 126.7292, 'factory')
on conflict (label) do update
set
  address = excluded.address,
  latitude = excluded.latitude,
  longitude = excluded.longitude,
  marker_type = excluded.marker_type;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'office_locations'
      and policyname = 'office_locations_service_role_all'
  ) then
    create policy office_locations_service_role_all
      on public.office_locations
      for all
      to service_role
      using (true)
      with check (true);
  end if;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'members'
      and policyname = 'members_service_role_all'
  ) then
    create policy members_service_role_all
      on public.members
      for all
      to service_role
      using (true)
      with check (true);
  end if;
end $$;

create or replace function public.restaurant_review_stats(p_restaurant_id bigint)
returns table (avg_rating numeric, review_count bigint)
language sql
stable
set search_path = public
as $$
  select
    case
      when count(*) = 0 then 0::numeric
      else round(avg(rating::numeric), 1)
    end as avg_rating,
    count(*)::bigint as review_count
  from public.restaurant_details
  where restaurant_id = p_restaurant_id;
$$;

grant execute on function public.restaurant_review_stats(bigint) to service_role;
grant execute on function public.restaurant_review_stats(bigint) to anon;
grant execute on function public.restaurant_review_stats(bigint) to authenticated;
