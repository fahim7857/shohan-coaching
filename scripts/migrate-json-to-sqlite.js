import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import db from '../src/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const teachersFile = path.join(__dirname, '../data/teachers.json');
const studentsFile = path.join(__dirname, '../data/students.json');

function migrateTeachers() {
    return new Promise((resolve, reject) => {
        if (!fs.existsSync(teachersFile)) {
            console.log('No teachers.json found, skipping teacher migration.');
            return resolve(0);
        }

        try {
            const data = JSON.parse(fs.readFileSync(teachersFile, 'utf-8'));
            if (!Array.isArray(data) || data.length === 0) {
                console.log('teachers.json is empty or not an array.');
                return resolve(0);
            }

            db.serialize(() => {
                db.run('BEGIN TRANSACTION;');
                const stmt = db.prepare(`
          INSERT OR REPLACE INTO teachers (id, name, designation, qualification, instructor, experience, faculty, image)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);

                let count = 0;
                data.forEach(t => {
                    stmt.run(
                        t.id || `teacher-${Date.now()}-${Math.random()}`,
                        t.name || '',
                        t.designation || '',
                        t.qualification || '',
                        t.instructor || '',
                        t.experience || '',
                        t.faculty || 'science',
                        t.image || ''
                    );
                    count++;
                });

                stmt.finalize();
                db.run('COMMIT;', (err) => {
                    if (err) {
                        console.error('Error committing teachers migration:', err);
                        return reject(err);
                    }
                    console.log(`Successfully migrated ${count} teachers to SQLite.`);
                    resolve(count);
                });
            });
        } catch (err) {
            console.error('Error reading/migrating teachers.json:', err);
            reject(err);
        }
    });
}

function migrateStudents() {
    return new Promise((resolve, reject) => {
        if (!fs.existsSync(studentsFile)) {
            console.log('No students.json found, skipping student migration.');
            return resolve(0);
        }

        try {
            const data = JSON.parse(fs.readFileSync(studentsFile, 'utf-8'));
            if (!Array.isArray(data) || data.length === 0) {
                console.log('students.json is empty or not an array.');
                return resolve(0);
            }

            db.serialize(() => {
                db.run('BEGIN TRANSACTION;');
                const stmt = db.prepare(`
          INSERT OR REPLACE INTO students (id, name, university, department, faculty, image)
          VALUES (?, ?, ?, ?, ?, ?)
        `);

                let count = 0;
                data.forEach(s => {
                    stmt.run(
                        s.id || `student-${Date.now()}-${Math.random()}`,
                        s.name || '',
                        s.university || '',
                        s.department || '',
                        s.faculty || 'science',
                        s.image || ''
                    );
                    count++;
                });

                stmt.finalize();
                db.run('COMMIT;', (err) => {
                    if (err) {
                        console.error('Error committing students migration:', err);
                        return reject(err);
                    }
                    console.log(`Successfully migrated ${count} students to SQLite.`);
                    resolve(count);
                });
            });
        } catch (err) {
            console.error('Error reading/migrating students.json:', err);
            reject(err);
        }
    });
}

async function runMigration() {
    console.log('Starting JSON to SQLite migration...');
    try {
        await migrateTeachers();
        await migrateStudents();
        console.log('Migration completed successfully.');
        db.close();
    } catch (err) {
        console.error('Migration failed:', err);
        db.close();
        process.exit(1);
    }
}

runMigration();
