<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('tasks', function (Blueprint $table) {
            $table->id();
            $table->string('title');
            $table->text('description')->default('');
            $table->string('project')->default('General');
            $table->string('priority')->default('Medium'); // Low | Medium | High | Critical
            $table->string('status')->default('Assigned');
            $table->unsignedTinyInteger('progress')->default(0);
            $table->timestamp('start_at');
            $table->timestamp('deadline_at')->index();
            $table->timestamp('completed_at')->nullable();
            $table->foreignId('created_by')->constrained('users');
            $table->string('recurrence')->default('none'); // none | daily | weekly
            $table->timestamps();

            $table->index('status');
        });

        Schema::create('task_assignees', function (Blueprint $table) {
            $table->foreignId('task_id')->constrained('tasks')->cascadeOnDelete();
            $table->foreignId('user_id')->constrained('users')->cascadeOnDelete();
            $table->primary(['task_id', 'user_id']);
            $table->index('user_id');
        });

        Schema::create('subtasks', function (Blueprint $table) {
            $table->id();
            $table->foreignId('task_id')->constrained('tasks')->cascadeOnDelete();
            $table->string('title');
            $table->boolean('completed')->default(false);
        });

        Schema::create('progress_updates', function (Blueprint $table) {
            $table->id();
            $table->foreignId('task_id')->constrained('tasks')->cascadeOnDelete();
            $table->foreignId('user_id')->constrained('users');
            $table->unsignedTinyInteger('percent');
            $table->text('note')->default('');
            $table->timestamp('timestamp');

            $table->index(['task_id', 'timestamp']);
        });

        Schema::create('extension_requests', function (Blueprint $table) {
            $table->id();
            $table->foreignId('task_id')->constrained('tasks')->cascadeOnDelete();
            $table->foreignId('requested_by')->constrained('users');
            $table->timestamp('old_deadline');
            $table->timestamp('new_deadline');
            $table->string('reason_category');
            $table->text('reason');
            $table->string('status')->default('Pending'); // Pending | Approved | Rejected | Counter-Proposed
            $table->foreignId('decided_by')->nullable()->constrained('users');
            $table->text('decision_note')->nullable();
            $table->timestamp('created_at');
            $table->timestamp('decided_at')->nullable();

            $table->index('task_id');
        });

        Schema::create('comments', function (Blueprint $table) {
            $table->id();
            $table->foreignId('task_id')->constrained('tasks')->cascadeOnDelete();
            $table->foreignId('user_id')->constrained('users');
            $table->text('body');
            $table->timestamp('created_at');

            $table->index('task_id');
        });

        Schema::create('notifications', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->constrained('users')->cascadeOnDelete();
            $table->string('type');
            $table->string('title');
            $table->text('message');
            $table->unsignedBigInteger('task_id')->nullable();
            $table->string('channel')->default('in_app');
            $table->timestamp('read_at')->nullable();
            $table->timestamp('created_at');

            $table->index(['user_id', 'created_at']);
        });

        Schema::create('audit_logs', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('actor_id');
            $table->string('actor_name');
            $table->string('action');
            $table->string('entity');
            $table->unsignedBigInteger('entity_id')->nullable();
            $table->json('before_json')->nullable();
            $table->json('after_json')->nullable();
            $table->timestamp('timestamp')->index();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('audit_logs');
        Schema::dropIfExists('notifications');
        Schema::dropIfExists('comments');
        Schema::dropIfExists('extension_requests');
        Schema::dropIfExists('progress_updates');
        Schema::dropIfExists('subtasks');
        Schema::dropIfExists('task_assignees');
        Schema::dropIfExists('tasks');
    }
};
