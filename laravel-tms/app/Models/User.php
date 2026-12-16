<?php

namespace App\Models;

use Illuminate\Foundation\Auth\User as Authenticatable;

class User extends Authenticatable
{
    protected $fillable = [
        'name',
        'email',
        'password',
        'role',
        'team',
        'timezone',
        'status',
        'quiet_start',
        'quiet_end',
        'email_enabled',
        'push_enabled',
        'api_token',
        'token_expires_at',
    ];

    protected $hidden = ['password', 'api_token'];

    protected $casts = [
        'email_enabled' => 'boolean',
        'push_enabled' => 'boolean',
        'token_expires_at' => 'datetime',
    ];

    public function assignedTasks()
    {
        return $this->belongsToMany(Task::class, 'task_assignees', 'user_id', 'task_id');
    }
}
