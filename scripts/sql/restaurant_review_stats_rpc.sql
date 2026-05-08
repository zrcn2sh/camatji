-- 리뷰 API에서 전체 행 스캔 없이 평균·건수만 조회하기 위한 함수입니다.
-- Supabase SQL Editor 또는 마이그레이션으로 한 번 실행하세요.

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
