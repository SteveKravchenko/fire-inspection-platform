-- The application role is not a superuser and cannot bypass row-level security, so tenant isolation always applies.
CREATE ROLE fip_app LOGIN PASSWORD 'fip_app' NOSUPERUSER NOBYPASSRLS;
CREATE DATABASE fip OWNER fip_app;
CREATE DATABASE fip_test OWNER fip_app;
