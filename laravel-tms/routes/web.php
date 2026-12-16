<?php

use Illuminate\Support\Facades\Route;

Route::get('/', fn () => response()->file(public_path('portal.html')));
Route::get('/app/{any?}', fn () => response()->file(public_path('app/index.html')))->where('any', '.*');
Route::get('/admin/{any?}', fn () => response()->file(public_path('admin/index.html')))->where('any', '.*');
