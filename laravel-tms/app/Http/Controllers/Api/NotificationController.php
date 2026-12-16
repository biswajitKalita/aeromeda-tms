<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Notification;
use App\Services\TaskLifecycleService;
use Illuminate\Http\Request;

class NotificationController extends Controller
{
    public function index(Request $request, TaskLifecycleService $service)
    {
        $service->syncOverdueAndReminders();
        $user = $request->attributes->get('auth_user');
        $rows = Notification::where('user_id', $user->id)
            ->orderByDesc('created_at')
            ->limit(60)
            ->get();

        return response()->json(['notifications' => $rows]);
    }

    public function readAll(Request $request)
    {
        $user = $request->attributes->get('auth_user');
        Notification::where('user_id', $user->id)
            ->whereNull('read_at')
            ->update(['read_at' => now()->utc()]);

        return response()->json(['ok' => true]);
    }

    public function testPush(Request $request, TaskLifecycleService $service)
    {
        $user = $request->attributes->get('auth_user');
        $title = trim((string) $request->input('title', 'Task Assigned'));
        $message = trim((string) $request->input('message', 'Cold-Chain Warehouse Temperature Audit is due in 3h 20m.'));

        $notif = $service->emitNotification($user->id, 'test_push', $title, $message, null, 'in_app,push');
        return response()->json(['ok' => true, 'id' => $notif->id]);
    }

    public function stream(Request $request)
    {
        $user = $request->attributes->get('auth_user');
        $lastId = (int) $request->query('last_id', 0);

        return response()->stream(function () use ($user, $lastId) {
            echo "retry: 8000\n\n";
            $items = Notification::where('user_id', $user->id)
                ->when($lastId > 0, fn ($q) => $q->where('id', '>', $lastId))
                ->orderBy('id')
                ->limit(20)
                ->get();

            foreach ($items as $item) {
                echo "id: {$item->id}\n";
                echo "event: notification\n";
                echo 'data: ' . json_encode($item) . "\n\n";
            }
            @ob_flush();
            @flush();
        }, 200, [
            'Content-Type' => 'text/event-stream; charset=utf-8',
            'Cache-Control' => 'no-cache',
            'X-Accel-Buffering' => 'no',
        ]);
    }
}
