<?php

use App\Http\Controllers\Api\AdminController;
use App\Http\Controllers\Api\AuthController;
use App\Http\Controllers\Api\EmployeeController;
use App\Http\Controllers\Api\NotificationController;
use Illuminate\Support\Facades\Route;

Route::get('/health', fn () => response()->json(['status' => 'ok', 'time' => now()->utc()->toIso8601ZuluString()]));

Route::post('/auth/login', [AuthController::class, 'login']);

Route::middleware('auth.bearer')->group(function () {
    Route::post('/auth/logout', [AuthController::class, 'logout']);
    Route::get('/me', [AuthController::class, 'me']);
    Route::post('/me/preferences', [AuthController::class, 'updatePreferences']);

    // Notifications & Live SSE
    Route::get('/notifications', [NotificationController::class, 'index']);
    Route::post('/notifications/read-all', [NotificationController::class, 'readAll']);
    Route::post('/notifications/test', [NotificationController::class, 'testPush']);
    Route::get('/notifications/stream', [NotificationController::class, 'stream']);

    // Employee Portal
    Route::get('/employee/tasks', [EmployeeController::class, 'tasks']);
    Route::get('/employee/performance', [EmployeeController::class, 'performance']);
    Route::get('/employee/history', [EmployeeController::class, 'history']);

    Route::post('/tasks/{id}/progress', [EmployeeController::class, 'updateProgress']);
    Route::post('/tasks/{id}/subtasks/toggle', [EmployeeController::class, 'toggleSubtask']);
    Route::post('/tasks/{id}/comments', [EmployeeController::class, 'addComment']);
    Route::post('/tasks/{id}/extension', [EmployeeController::class, 'requestExtension']);

    // Admin Console (Server-side RBAC enforced)
    Route::middleware('admin.role')->prefix('admin')->group(function () {
        Route::get('/dashboard', [AdminController::class, 'dashboard']);
        Route::get('/tasks', [AdminController::class, 'tasks']);
        Route::post('/tasks', [AdminController::class, 'createTask']);
        Route::post('/tasks/{id}/verify', [AdminController::class, 'verifyTask']);
        Route::post('/tasks/{id}/delete', [AdminController::class, 'deleteTask']);

        Route::get('/extensions', [AdminController::class, 'extensions']);
        Route::post('/extensions/{id}/decide', [AdminController::class, 'decideExtension']);

        Route::get('/reports', [AdminController::class, 'reports']);
        Route::get('/users', [AdminController::class, 'users']);
        Route::post('/users', [AdminController::class, 'createUser']);
        Route::post('/users/{id}/update', [AdminController::class, 'updateUser']);
        Route::post('/users/{id}/toggle-status', [AdminController::class, 'toggleUserStatus']);
        Route::post('/me/password', [AdminController::class, 'changeOwnPassword']);

        Route::get('/history', [AdminController::class, 'history']);
        Route::get('/audit-logs', [AdminController::class, 'auditLogs']);
        Route::get('/backup', [AdminController::class, 'backup']);
    });
});
