#!/usr/bin/env node
/**
 * This script creates a junction (symlink) from db-library's node_modules/sequelize
 * to dbis-backend's node_modules/sequelize. This ensures both packages use the
 * same Sequelize instance, preventing the "not a subclass of Sequelize.Model" error.
 * 
 * Run this after npm install in either db-library or dbis-backend.
 */

import { existsSync, rmSync, symlinkSync, lstatSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const backendSequelize = resolve(__dirname, '../node_modules/sequelize');
const dbLibrarySequelize = resolve(__dirname, '../../db-library/node_modules/sequelize');

console.log('🔗 Linking Sequelize packages...');

// Check if backend sequelize exists
if (!existsSync(backendSequelize)) {
    console.error('❌ Backend sequelize not found at:', backendSequelize);
    console.error('   Run "npm install" in dbis-backend first.');
    process.exit(1);
}

// Remove existing db-library sequelize if it exists and is not already a symlink
if (existsSync(dbLibrarySequelize)) {
    const stats = lstatSync(dbLibrarySequelize);
    if (stats.isSymbolicLink()) {
        console.log('✅ Sequelize is already linked');
        process.exit(0);
    }
    console.log('🗑️  Removing db-library sequelize copy...');
    rmSync(dbLibrarySequelize, { recursive: true, force: true });
}

// Create junction
try {
    symlinkSync(backendSequelize, dbLibrarySequelize, 'junction');
    console.log('✅ Successfully linked sequelize:');
    console.log('   From:', dbLibrarySequelize);
    console.log('   To:  ', backendSequelize);
} catch (error) {
    console.error('❌ Failed to create junction:', error.message);
    process.exit(1);
}
