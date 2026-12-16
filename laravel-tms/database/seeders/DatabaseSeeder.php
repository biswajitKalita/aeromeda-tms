<?php

namespace Database\Seeders;

use App\Models\User;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\Hash;

class DatabaseSeeder extends Seeder
{
    public function run(): void
    {
        if (User::where('email', 'biswajit@aeromeda.com')->exists()) {
            return;
        }

        User::create([
            'name' => 'Biswajit Sahoo',
            'email' => 'biswajit@aeromeda.com',
            'password' => Hash::make('Aeromeda@123'),
            'role' => 'super_admin',
            'team' => 'Executive & Ops',
            'timezone' => 'Asia/Kolkata',
            'status' => 'active',
        ]);
    }
}
