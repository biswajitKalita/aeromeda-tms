<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\User;
use App\Services\TaskLifecycleService;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;

class AuthController extends Controller
{
    public function login(Request $request, TaskLifecycleService $service)
    {
        $email = strtolower(trim((string) $request->input('email', '')));
        $password = (string) $request->input('password', '');
        $portal = (string) $request->input('portal', 'employee');

        $user = User::whereRaw('LOWER(email) = ?', [$email])->first();
        if (!$user || !Hash::check($password, $user->password)) {
            return response()->json(['error' => 'Invalid email or password'], 401);
        }
        if ($user->status !== 'active') {
            return response()->json(['error' => 'Account is deactivated'], 403);
        }
        if ($portal === 'admin' && !in_array($user->role, ['admin', 'super_admin'], true)) {
            return response()->json(['error' => 'Access denied: Admin or Super Admin role required'], 403);
        }

        $token = Str::random(48);
        $user->api_token = $token;
        $user->token_expires_at = now()->addHours(12);
        $user->save();

        if ($portal === 'admin') {
            $service->logAudit($user, 'ADMIN_LOGIN', 'User', $user->id, null, ['portal' => 'admin']);
        }

        return response()->json([
            'token' => $token,
            'user' => $user->only([
                'id', 'name', 'email', 'role', 'team', 'timezone',
                'status', 'quiet_start', 'quiet_end', 'email_enabled', 'push_enabled',
            ]),
        ]);
    }

    public function logout(Request $request)
    {
        $user = $request->attributes->get('auth_user');
        if ($user) {
            $user->api_token = null;
            $user->token_expires_at = null;
            $user->save();
        }
        return response()->json(['ok' => true]);
    }

    public function me(Request $request)
    {
        $user = $request->attributes->get('auth_user');
        return response()->json([
            'user' => $user->only([
                'id', 'name', 'email', 'role', 'team', 'timezone',
                'status', 'quiet_start', 'quiet_end', 'email_enabled', 'push_enabled',
            ]),
        ]);
    }

    public function updatePreferences(Request $request)
    {
        $user = $request->attributes->get('auth_user');
        $user->quiet_start = $request->input('quiet_start', $user->quiet_start);
        $user->quiet_end = $request->input('quiet_end', $user->quiet_end);
        $user->email_enabled = (bool) $request->input('email_enabled', $user->email_enabled);
        $user->push_enabled = (bool) $request->input('push_enabled', $user->push_enabled);
        $user->save();

        return response()->json(['ok' => true]);
    }
}
