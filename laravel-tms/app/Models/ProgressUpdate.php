<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class ProgressUpdate extends Model
{
    public $timestamps = false;
    protected $fillable = ['task_id', 'user_id', 'percent', 'note', 'timestamp'];
    protected $casts = ['timestamp' => 'datetime'];

    public function user()
    {
        return $this->belongsTo(User::class);
    }
}
