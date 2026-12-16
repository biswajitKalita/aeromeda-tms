<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class AuditLog extends Model
{
    public $timestamps = false;
    protected $fillable = [
        'actor_id', 'actor_name', 'action', 'entity', 'entity_id',
        'before_json', 'after_json', 'timestamp',
    ];
    protected $casts = [
        'before_json' => 'array',
        'after_json' => 'array',
        'timestamp' => 'datetime',
    ];
}
