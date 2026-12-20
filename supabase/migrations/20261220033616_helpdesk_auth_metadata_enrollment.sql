-- GoTrue's admin creation API sets app metadata after inserting its auth row.
-- Enroll on that update as well as on inserts that already include metadata.
create trigger helpdesk_staff_enrollment_metadata after update of raw_app_meta_data on auth.users
  for each row when (
    (old.raw_app_meta_data->'helpdesk_enrollment_v2') is null
      and (new.raw_app_meta_data->'helpdesk_enrollment_v2') is not null
  )
  execute function helpdesk_team.enroll_staff();
