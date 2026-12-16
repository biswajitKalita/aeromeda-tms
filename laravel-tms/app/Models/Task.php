<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class Task extends Model
{
    protected $fillable = [
        'title',
        'description',
        'project',
        'priority',
        'status',
        'progress',
        'start_at',
        'deadline_at',
        'completed_at',
        'created_by',
        'recurrence',
    ];

    protected $casts = [
        'start_at' => 'datetime',
        'deadline_at' => 'datetime',
        'completed_at' => 'datetime',
    ];

    public function assignees()
    {
        return $this->belongsToMany(User::class, 'task_assignees', 'task_id', 'user_id');
    }

    public function creator()
    {
        return $this->belongsTo(User::class, 'created_by');
    }

    public function subtasks()
    {
        return $this->hasMany(Subtask::class);
    }

    public function progressUpdates()
    {
        return $this->hasMany(ProgressUpdate::class)->orderByDesc('timestamp');
    }

    public function comments()
    {
        return $this->hasMany(Comment::class)->orderBy('created_at');
    }

    public function extensions()
    {
        return $this->hasMany(ExtensionRequest::class)->orderByDesc('created_at');
    }
}
