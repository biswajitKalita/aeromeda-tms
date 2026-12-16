<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('users', function (Blueprint $table) {
            $table->id();
            $table->string('name');
            $table->string('email')->unique();
            $table->string('password');
            $table->string('role')->default('employee'); // employee | admin | super_admin
            $table->string('team')->default('Operations');
            $table->string('timezone')->default('Asia/Kolkata');
            $table->string('status')->default('active'); // active | inactive
            $table->string('quiet_start')->default('21:00');
            $table->string('quiet_end')->default('08:00');
            $table->boolean('email_enabled')->default(true);
            $table->boolean('push_enabled')->default(true);
            $table->string('api_token', 80)->nullable()->unique();
            $table->timestamp('token_expires_at')->nullable();
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('users');
    }
};
