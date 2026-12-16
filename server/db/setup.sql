-- Run ONCE as the MySQL root/admin user, BEFORE schema.sql. Change the password first (16+ random characters).
-- Example password generator:  openssl rand -base64 24
CREATE DATABASE IF NOT EXISTS farmprice CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- The app logs in with this account. It can NOT create, drop, or alter tables, and it can only
-- connect from the same computer. If the app is ever hacked, the damage is limited.
CREATE USER IF NOT EXISTS 'farmprice_app'@'localhost' IDENTIFIED BY 'CHANGE_ME_TO_A_LONG_RANDOM_PASSWORD';
CREATE USER IF NOT EXISTS 'farmprice_app'@'127.0.0.1' IDENTIFIED BY 'CHANGE_ME_TO_A_LONG_RANDOM_PASSWORD';
GRANT SELECT, INSERT, UPDATE ON farmprice.* TO 'farmprice_app'@'localhost';
GRANT SELECT, INSERT, UPDATE ON farmprice.* TO 'farmprice_app'@'127.0.0.1';
FLUSH PRIVILEGES;
