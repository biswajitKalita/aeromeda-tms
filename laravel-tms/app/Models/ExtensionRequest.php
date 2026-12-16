<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class ExtensionRequest extends Model
{
    public $timestamps = false;
    protected $fillable = [
        'task_id', 'requested_by', 'old_deadline', 'new_deadline',
        'reason_category', 'reason', 'status', 'decided_by',
        'decision_note', 'created_at', 'decided_at',
    ];
    protected $casts = [
        'old_deadline' => 'datetime',
        'new_deadline' => 'datetime',
        'created_at' => 'datetime',
        'decided_at' => 'datetime',
    ];

    public function task()
    {
        return $this->belongsTo(Task::class);
    }

    public function requester()
    {
        return $this->belongsTo(User::class, 'requested_by');
    }

    public function decider()
    {
        return $this->belongsTo(User::class, 'decided_by');
    }
}
