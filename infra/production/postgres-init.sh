#!/bin/sh
# Runs once, when the database volume is empty. The app's role is not a superuser and cannot bypass row-level security,
# so one company can never read another company's rows, even through a mistake in the code.
set -eu
psql -v ON_ERROR_STOP=1 -v password="$DB_PASSWORD" -U postgres <<'SQL'
CREATE ROLE fip_app LOGIN PASSWORD :'password' NOSUPERUSER NOBYPASSRLS;
CREATE DATABASE fip OWNER fip_app;
SQL
