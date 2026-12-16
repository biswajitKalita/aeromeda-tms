<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class Subtask extends Model
{
    public $timestamps = false;
    protected $fillable = ['task_id', 'title', 'completed'];
    protected $casts = ['completed' => 'boolean'];
}
