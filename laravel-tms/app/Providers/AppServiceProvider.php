<?php

namespace App\Providers;

use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        error_reporting(E_ALL & ~E_DEPRECATED);
    }

    public function boot(): void
    {
        ini_set('display_errors', '0');
        error_reporting(E_ALL & ~E_DEPRECATED & ~E_USER_DEPRECATED);

        $prev = set_error_handler(function (int $level, string $message, string $file = '', int $line = 0) use (&$prev) {
            if (
                $level === E_DEPRECATED
                || $level === E_USER_DEPRECATED
                || str_contains($message, 'will be required in PHP 9.0')
                || str_contains($message, 'spl_object_hash()')
            ) {
                return true;
            }
            return $prev ? $prev($level, $message, $file, $line) : false;
        });
    }
}
