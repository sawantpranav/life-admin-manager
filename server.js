import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import https from 'https';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const JWT_SECRET = process.env.JWT_SECRET || 'CHANGE_THIS_SECRET';
const PORT = process.env.PORT || 4000;
const certPath = path.join(__dirname, 'cert.pem');
const keyPath = path.join(__dirname, 'key.pem');
const USE_HTTPS = false;

const app = express();
app.use(cors());
app.options('*', cors()); // Handle preflight requests
app.use(express.json());

// Serve static files from parent directory with no-cache headers for HTML
app.use((req, res, next) => {
  if (req.path.endsWith('.html')) {
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
  }
  next();
});
app.use(express.static(path.join(__dirname, '..')));

// Redirect root to the lightweight launcher page
app.get('/', (req, res) => {
  console.log('[Route] GET / requested, redirecting to /index.html');
  res.redirect(302, '/index.html');
});

// Catch-all for requests to root paths
app.get('/*.html', (req, res, next) => {
  const filePath = path.join(__dirname, '..', req.path);
  console.log('[Route] HTML file requested:', filePath);
  res.sendFile(filePath, (err) => {
    if (err && err.code === 'ENOENT') {
      next(); // File not found, continue to next handler
    } else if (err) {
      console.error('[Route] Error serving HTML:', err.message);
      res.status(500).send('Error loading file');
    }
  });
});

// health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString(), db: dbReady ? 'ready' : 'initializing' });
});

// Fast token verification (no database needed)
app.get('/api/verify-token', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'No token' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    res.json({ valid: true, user: payload });
  } catch (error) {
    res.status(401).json({ message: 'Invalid token' });
  }
});

// Middleware to check if database is ready
const dbReadyMiddleware = (req, res, next) => {
  if (!dbReady) {
    return res.status(503).json({ message: 'Database is still initializing. Please try again in a few seconds.' });
  }
  next();
};

// DB initialization - separated from server startup
let db;
let dbReady = false;

async function initDb() {
  try {
    const dbPath = path.join(__dirname, '..', 'life-admin.db');
    console.log('[DB] Path:', dbPath);
    
    db = await open({ 
      filename: dbPath, 
      driver: sqlite3.Database 
    });
    
    console.log('[DB] Connection opened');
    
    // Create all tables in a single optimized statement
    await db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      
      CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        priority TEXT,
        due_date TEXT,
        reminder_time TEXT,
        category TEXT,
        completed INTEGER DEFAULT 0,
        reminded INTEGER DEFAULT 0,
        recurring INTEGER DEFAULT 0,
        subtasks TEXT,
        time_spent INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      
      CREATE TABLE IF NOT EXISTS notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        title TEXT,
        content TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      
      CREATE TABLE IF NOT EXISTS goals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        target_date TEXT,
        completed INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      
      CREATE TABLE IF NOT EXISTS habits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        frequency TEXT DEFAULT 'daily',
        completed_dates TEXT,
        streak INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      
      CREATE TABLE IF NOT EXISTS time_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        task_id INTEGER,
        start_time DATETIME,
        end_time DATETIME,
        duration INTEGER,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );
    `);
    
    dbReady = true;
    console.log('[DB] ✓ Tables ready');
    return true;
    
  } catch (err) {
    console.error('[DB] ✗ Error:', err.message);
    throw err;
  }
}

// Database will be initialized when server starts
console.log('[Startup] Module loaded');

// auth helpers
function createToken(user) {
  return jwt.sign({ id: user.id, email: user.email, name: user.name }, JWT_SECRET, { expiresIn: '7d' });
}

const authMiddleware = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'No token' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch (error) {
    res.status(401).json({ message: 'Invalid token' });
  }
};

function calculateNextDueDate(currentDueDate) {
  if (!currentDueDate) return '';
  const date = new Date(currentDueDate);
  date.setDate(date.getDate() + 1); // Daily recurring
  return date.toISOString().split('T')[0];
}

// user endpoints
app.post('/api/register', dbReadyMiddleware, async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password || password.length < 6) {
      return res.status(400).json({ message: 'Invalid input' });
    }

    const existing = await db.get('SELECT id FROM users WHERE email = ?', [email]);
    if (existing) return res.status(400).json({ message: 'Email already registered' });

    const hashed = await bcrypt.hash(password, 10);
    const result = await db.run(
      'INSERT INTO users (name,email,password) VALUES (?,?,?)',
      [name.trim(), email.trim().toLowerCase(), hashed]
    );

    const user = { id: result.lastID, name: name.trim(), email: email.trim().toLowerCase() };
    res.json({ token: createToken(user), user });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ message: 'Server error: ' + err.message });
  }
});

app.post('/api/login', dbReadyMiddleware, async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ message: 'Email and password required' });

  const user = await db.get('SELECT * FROM users WHERE email = ?', [email.trim().toLowerCase()]);
  if (!user) return res.status(401).json({ message: 'Invalid credentials' });

  const ok = await bcrypt.compare(password, user.password);
  if (!ok) return res.status(401).json({ message: 'Invalid credentials' });

  res.json({
    token: createToken({ id: user.id, name: user.name, email: user.email }),
    user: { id: user.id, name: user.name, email: user.email }
  });
});

app.get('/api/user', authMiddleware, async (req, res) => {
  const user = await db.get('SELECT id,name,email FROM users WHERE id = ?', [req.user.id]);
  if (!user) return res.status(404).json({ message: 'User not found' });
  res.json(user);
});

// logout endpoint (optional, since JWT is stateless)
app.post('/api/logout', authMiddleware, (req, res) => {
  res.json({ message: 'Logged out' });
});

// tasks endpoints
app.get('/api/tasks', authMiddleware, async (req, res) => {
  const tasks = await db.all('SELECT * FROM tasks WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  tasks.forEach(task => {
    task.subtasks = JSON.parse(task.subtasks || '[]');
  });
  res.json(tasks);
});

app.post('/api/tasks', authMiddleware, async (req, res) => {
  const { title, description, priority, dueDate, reminderTime, category, recurring, subtasks } = req.body;
  if (!title || title.trim().length === 0) return res.status(400).json({ message: 'Title required' });

  const result = await db.run(
    `INSERT INTO tasks (user_id,title,description,priority,due_date,reminder_time,category,completed,reminded,recurring,subtasks,time_spent)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [req.user.id, title.trim(), description?.trim() || '', priority || 'medium', dueDate || '', reminderTime || '', category || 'other', 0, 0, recurring ? 1 : 0, JSON.stringify(subtasks || []), 0]
  );
  const task = await db.get('SELECT * FROM tasks WHERE id = ?', [result.lastID]);
  task.subtasks = JSON.parse(task.subtasks || '[]');
  res.json(task);
});

app.put('/api/tasks/:id', authMiddleware, async (req, res) => {
  const { id } = req.params;
  const existing = await db.get('SELECT * FROM tasks WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!existing) return res.status(404).json({ message: 'Task not found' });

  const { title, description, priority, dueDate, reminderTime, category, completed, reminded, recurring, subtasks, timeSpent } = req.body;
  const wasCompleted = existing.completed;
  const isNowCompleted = completed ? 1 : 0;

  await db.run(
    `UPDATE tasks SET title=?,description=?,priority=?,due_date=?,reminder_time=?,category=?,completed=?,reminded=?,recurring=?,subtasks=?,time_spent=? WHERE id=?`,
    [
      title ?? existing.title,
      description ?? existing.description,
      priority ?? existing.priority,
      dueDate ?? existing.due_date,
      reminderTime ?? existing.reminder_time,
      category ?? existing.category,
      isNowCompleted,
      reminded ? 1 : 0,
      recurring ? 1 : 0,
      subtasks ? JSON.stringify(subtasks) : existing.subtasks,
      timeSpent ?? existing.time_spent,
      id
    ]
  );

  // Handle recurring tasks
  if (!wasCompleted && isNowCompleted && existing.recurring) {
    const nextDueDate = calculateNextDueDate(existing.due_date);
    const result = await db.run(
      `INSERT INTO tasks (user_id,title,description,priority,due_date,reminder_time,category,completed,reminded,recurring,subtasks,time_spent)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [req.user.id, existing.title, existing.description, existing.priority, nextDueDate, existing.reminder_time, existing.category, 0, 0, 1, existing.subtasks, 0]
    );
  }

  const updated = await db.get('SELECT * FROM tasks WHERE id = ?', [id]);
  updated.subtasks = JSON.parse(updated.subtasks || '[]');
  res.json(updated);
});

app.delete('/api/tasks/:id', authMiddleware, async (req, res) => {
  const { id } = req.params;
  await db.run('DELETE FROM tasks WHERE id = ? AND user_id = ?', [id, req.user.id]);
  res.json({ success: true });
});

// tasks stats endpoint
app.get('/api/tasks/stats', authMiddleware, async (req, res) => {
  const total = await db.get('SELECT COUNT(*) as count FROM tasks WHERE user_id = ?', [req.user.id]);
  const completed = await db.get('SELECT COUNT(*) as count FROM tasks WHERE user_id = ? AND completed = 1', [req.user.id]);
  const pending = total.count - completed.count;
  const completionRate = total.count > 0 ? Math.round((completed.count / total.count) * 100) : 0;
  res.json({
    total: total.count,
    completed: completed.count,
    pending,
    completionRate
  });
});

// notes endpoints
app.get('/api/notes', authMiddleware, async (req, res) => {
  const notes = await db.all('SELECT * FROM notes WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  res.json(notes);
});

app.post('/api/notes', authMiddleware, async (req, res) => {
  const { title, content } = req.body;
  if (!title || title.trim().length === 0) return res.status(400).json({ message: 'Title required' });

  const result = await db.run(
    'INSERT INTO notes (user_id, title, content) VALUES (?,?,?)',
    [req.user.id, title.trim(), content?.trim() || '']
  );
  const note = await db.get('SELECT * FROM notes WHERE id = ?', [result.lastID]);
  res.json(note);
});

app.delete('/api/notes/:id', authMiddleware, async (req, res) => {
  const { id } = req.params;
  await db.run('DELETE FROM notes WHERE id = ? AND user_id = ?', [id, req.user.id]);
  res.json({ success: true });
});

// goals endpoints
app.get('/api/goals', authMiddleware, async (req, res) => {
  const goals = await db.all('SELECT * FROM goals WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  res.json(goals);
});

app.post('/api/goals', authMiddleware, async (req, res) => {
  const { title, description, targetDate } = req.body;
  if (!title || title.trim().length === 0) return res.status(400).json({ message: 'Title required' });

  const result = await db.run(
    'INSERT INTO goals (user_id, title, description, target_date, completed) VALUES (?,?,?,?,?)',
    [req.user.id, title.trim(), description?.trim() || '', targetDate || '', 0]
  );
  const goal = await db.get('SELECT * FROM goals WHERE id = ?', [result.lastID]);
  res.json(goal);
});

app.put('/api/goals/:id', authMiddleware, async (req, res) => {
  const { id } = req.params;
  const existing = await db.get('SELECT * FROM goals WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!existing) return res.status(404).json({ message: 'Goal not found' });

  const { title, description, targetDate, completed } = req.body;
  await db.run(
    'UPDATE goals SET title=?, description=?, target_date=?, completed=? WHERE id=?',
    [
      title ?? existing.title,
      description ?? existing.description,
      targetDate ?? existing.target_date,
      completed ? 1 : 0,
      id
    ]
  );
  const updated = await db.get('SELECT * FROM goals WHERE id = ?', [id]);
  res.json(updated);
});

app.delete('/api/goals/:id', authMiddleware, async (req, res) => {
  const { id } = req.params;
  await db.run('DELETE FROM goals WHERE id = ? AND user_id = ?', [id, req.user.id]);
  res.json({ success: true });
});

// goals weekly stats endpoint
app.get('/api/goals/weekly-stats', authMiddleware, async (req, res) => {
  const now = new Date();
  const dayOfWeek = now.getDay();
  const startOfWeek = new Date(now);
  startOfWeek.setDate(now.getDate() - dayOfWeek);
  startOfWeek.setHours(0, 0, 0, 0);
  const endOfWeek = new Date(startOfWeek);
  endOfWeek.setDate(startOfWeek.getDate() + 7);
  
  const weekStart = startOfWeek.toISOString().split('T')[0];
  const weekEnd = endOfWeek.toISOString().split('T')[0];
  
  const allWeekly = await db.get(
    'SELECT COUNT(*) as count FROM goals WHERE user_id = ? AND target_date >= ? AND target_date < ?',
    [req.user.id, weekStart, weekEnd]
  );
  const completedWeekly = await db.get(
    'SELECT COUNT(*) as count FROM goals WHERE user_id = ? AND completed = 1 AND target_date >= ? AND target_date < ?',
    [req.user.id, weekStart, weekEnd]
  );
  
  res.json({
    total: allWeekly?.count || 0,
    completed: completedWeekly?.count || 0
  });
});

// habits endpoints
app.get('/api/habits', authMiddleware, async (req, res) => {
  const habits = await db.all('SELECT * FROM habits WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  habits.forEach(habit => {
    habit.completed_dates = JSON.parse(habit.completed_dates || '[]');
  });
  res.json(habits);
});

app.post('/api/habits', authMiddleware, async (req, res) => {
  const { title, description, frequency, completed_dates, streak } = req.body;
  if (!title || title.trim().length === 0) return res.status(400).json({ message: 'Title required' });

  const result = await db.run(
    'INSERT INTO habits (user_id, title, description, frequency, completed_dates, streak) VALUES (?,?,?,?,?,?)',
    [req.user.id, title.trim(), description?.trim() || '', frequency || 'daily', JSON.stringify(completed_dates || []), streak || 0]
  );
  const habit = await db.get('SELECT * FROM habits WHERE id = ?', [result.lastID]);
  habit.completed_dates = JSON.parse(habit.completed_dates || '[]');
  res.json(habit);
});

app.put('/api/habits/:id', authMiddleware, async (req, res) => {
  const { id } = req.params;
  const existing = await db.get('SELECT * FROM habits WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!existing) return res.status(404).json({ message: 'Habit not found' });

  const { title, description, frequency, completed_dates, streak } = req.body;
  await db.run(
    'UPDATE habits SET title=?, description=?, frequency=?, completed_dates=?, streak=? WHERE id=?',
    [
      title ?? existing.title,
      description ?? existing.description,
      frequency ?? existing.frequency,
      completed_dates ? JSON.stringify(completed_dates) : existing.completed_dates,
      streak ?? existing.streak,
      id
    ]
  );
  const updated = await db.get('SELECT * FROM habits WHERE id = ?', [id]);
  updated.completed_dates = JSON.parse(updated.completed_dates || '[]');
  res.json(updated);
});

app.delete('/api/habits/:id', authMiddleware, async (req, res) => {
  const { id } = req.params;
  await db.run('DELETE FROM habits WHERE id = ? AND user_id = ?', [id, req.user.id]);
  res.json({ success: true });
});

// time tracking endpoints
app.post('/api/time/start/:taskId', authMiddleware, async (req, res) => {
  const { taskId } = req.params;
  const task = await db.get('SELECT * FROM tasks WHERE id = ? AND user_id = ?', [taskId, req.user.id]);
  if (!task) return res.status(404).json({ message: 'Task not found' });

  const result = await db.run(
    'INSERT INTO time_entries (user_id, task_id, start_time) VALUES (?,?,?)',
    [req.user.id, taskId, new Date().toISOString()]
  );
  res.json({ id: result.lastID });
});

app.post('/api/time/stop/:entryId', authMiddleware, async (req, res) => {
  const { entryId } = req.params;
  const entry = await db.get('SELECT * FROM time_entries WHERE id = ? AND user_id = ?', [entryId, req.user.id]);
  if (!entry) return res.status(404).json({ message: 'Time entry not found' });

  const endTime = new Date();
  const startTime = new Date(entry.start_time);
  const duration = Math.floor((endTime - startTime) / 1000); // seconds

  await db.run(
    'UPDATE time_entries SET end_time=?, duration=? WHERE id=?',
    [endTime.toISOString(), duration, entryId]
  );

  // Update task time_spent
  await db.run(
    'UPDATE tasks SET time_spent = time_spent + ? WHERE id = ?',
    [duration, entry.task_id]
  );

  res.json({ duration });
});

app.get('/api/time/entries/:taskId', authMiddleware, async (req, res) => {
  const { taskId } = req.params;
  const entries = await db.all('SELECT * FROM time_entries WHERE task_id = ? AND user_id = ? ORDER BY start_time DESC', [taskId, req.user.id]);
  res.json(entries);
});

// today's focus sessions count
app.get('/api/time/today-sessions', authMiddleware, async (req, res) => {
  const today = new Date().toISOString().split('T')[0];
  const sessions = await db.get(
    'SELECT COUNT(*) as count FROM time_entries WHERE user_id = ? AND DATE(start_time) = ?',
    [req.user.id, today]
  );
  res.json({
    sessions: sessions?.count || 0
  });
});

// error handling middleware
app.use((err, req, res, next) => {
  console.error('[Error]', err.stack);
  res.status(500).json({ message: 'Something went wrong!' });
});

// Start server immediately and initialize database in background
async function startServer() {
  try {
    let server;
    const protocol = USE_HTTPS ? 'https' : 'http';
    const url = `${protocol}://localhost:${PORT}`;

    if (USE_HTTPS) {
      // Use HTTPS with self-signed certificate
      const cert = fs.readFileSync(path.join(__dirname, 'cert.pem'), 'utf8');
      const key = fs.readFileSync(path.join(__dirname, 'key.pem'), 'utf8');
      server = https.createServer({ cert, key }, app);
    } else {
      // Fall back to HTTP
      server = app;
    }

    // Start listening immediately
    if (USE_HTTPS) {
      server.listen(PORT, '0.0.0.0', () => {
        const msg = `
╔════════════════════════════════════════╗
║  ✓ Server Running Securely (HTTPS)!    ║
║  ${url.padEnd(39)}║
║  Open this URL in your browser        ║
║                                        ║
║  Note: You may see a security warning  ║
║  for self-signed certificate - OK ✓    ║
╚════════════════════════════════════════╝`;
        console.log(msg);
      });
    } else {
      app.listen(PORT, '0.0.0.0', () => {
        const msg = `
╔════════════════════════════════════════╗
║  ✓ Server Running Successfully!        ║
║  ${url.padEnd(39)}║
║  Open this URL in your browser        ║
╚════════════════════════════════════════╝`;
        console.log(msg);
      });
    }
    
    // Initialize database in the background
    console.log('[DB] Initializing database in background...');
    initDb().catch(err => {
      console.error('[DB] ✗ Background initialization error:', err.message);
    });
    
  } catch (error) {
    console.error('[Startup] ✗ Failed to start server:', error.message);
    process.exit(1);
  }
}

// Start the server
startServer();