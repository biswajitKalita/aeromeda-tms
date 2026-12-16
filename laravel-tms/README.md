# Aeromeda TMS — Laravel Edition

Complete Laravel 11 implementation of **Aeromeda TMS** (Employee Portal `/app/` + Admin Console `/admin/`) with:
- Server-side RBAC (`auth.bearer` + `admin.role` middleware)
- Automatic overdue detection & relative deadline reminders
- Smartphone-optimized UI & PWA Service Worker (`public/app/sw.js`)
- Live SSE notification stream (`/api/notifications/stream`)
- Full activity history & audit logs for Employees and Admins

## Setup & Run (Requires PHP 8.2+ & Composer)

```bash
cd laravel-tms
composer install
cp .env.example .env
php artisan key:generate

# Using SQLite (default):
type nul > database\database.sqlite
php artisan migrate --seed

php artisan serve --port=8000
```

Then open:
- Gateway: `http://127.0.0.1:8000/`
- Employee Portal: `http://127.0.0.1:8000/app/` (`rohan@aeromeda.com` / `Aeromeda@123`)
- Admin Console: `http://127.0.0.1:8000/admin/` (`biswajit@aeromeda.com` / `Aeromeda@123`)

## Production (MySQL / PostgreSQL)
Update `DB_CONNECTION`, `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME`, and `DB_PASSWORD` in `.env`, then run `php artisan migrate --seed`.
