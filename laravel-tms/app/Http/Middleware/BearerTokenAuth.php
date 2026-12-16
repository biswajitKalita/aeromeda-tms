<?php

namespace App\Http\Middleware;

use App\Models\User;
use Closure;
use Illuminate\Http\Request;

class BearerTokenAuth
{
    public function handle(Request $request, Closure $next)
    {
        $header = $request->header('Authorization', '');
        $token = '';
        if (str_starts_with($header, 'Bearer ')) {
            $token = trim(substr($header, 7));
        } elseif ($request->query('token')) {
            $token = trim((string) $request->query('token'));
        }

        if ($token === '') {
            return response()->json(['error' => 'Unauthorized'], 401);
        }

        $user = User::where('api_token', $token)
            ->where('status', 'active')
            ->first();

        if (!$user || ($user->token_expires_at && now()->gt($user->token_expires_at))) {
            return response()->json(['error' => 'Unauthorized'], 401);
        }

        $request->attributes->set('auth_user', $user);
        return $next($request);
    }
}
