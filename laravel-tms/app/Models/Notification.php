<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class Notification extends Model
{
    public $timestamps = false;
    protected $fillable = [
        'user_id', 'type', 'title', 'message', 'task_id', 'channel', 'read_at', 'created_at',
    ];
    protected $casts = [
        'read_at' => 'datetime',
        'created_at' => 'datetime',
    ];
}
