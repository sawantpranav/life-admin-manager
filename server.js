import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import Database from 'better-sqlite3';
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

function initDb() {
  try {
    const dbPath = path.join(__dirname, '..', 'life-admin.db');
    console.log('[DB] Path:', dbPath);

    db = new Database(dbPath);
    console.log('[DB] Connection opened');

    // Enable foreign keys and WAL mode
    db.pragma('foreign_keys = ON');
    db.pragma('journal_mode = WAL');

    // Create all tables
    const createTablesSQL = `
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
    `;

    db.exec(createTablesSQL);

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
app.post('/api/register', dbReadyMiddleware, (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password || password.length < 6) {
      return res.status(400).json({ message: 'Invalid input' });
    }

    const existingStmt = db.prepare('SELECT id FROM users WHERE email = ?');
    const existing = existingStmt.get(email);
    if (existing) return res.status(400).json({ message: 'Email already registered' });

    const hashed = bcrypt.hashSync(password, 10);
    const insertStmt = db.prepare('INSERT INTO users (name,email,password) VALUES (?,?,?)');
    const result = insertStmt.run(name.trim(), email.trim().toLowerCase(), hashed);

    const user = { id: result.lastInsertRowid, name: name.trim(), email: email.trim().toLowerCase() };
    res.json({ token: createToken(user), user });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ message: 'Server error: ' + err.message });
  }
});

app.post('/api/login', dbReadyMiddleware, (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ message: 'Email and password required' });

  const userStmt = db.prepare('SELECT * FROM users WHERE email = ?');
  const user = userStmt.get(email.trim().toLowerCase());
  if (!user) return res.status(401).json({ message: 'Invalid credentials' });

  const ok = bcrypt.compareSync(password, user.password);
  if (!ok) return res.status(401).json({ message: 'Invalid credentials' });

  res.json({
    token: createToken({ id: user.id, name: user.name, email: user.email }),
    user: { id: user.id, name: user.name, email: user.email }
  });
});

app.get('/api/user', authMiddleware, (req, res) => {
  const userStmt = db.prepare('SELECT id,name,email FROM users WHERE id = ?');
  const user = userStmt.get(req.user.id);
  if (!user) return res.status(404).json({ message: 'User not found' });
  res.json(user);
});

// logout endpoint (optional, since JWT is stateless)
app.post('/api/logout', authMiddleware, (req, res) => {
  res.json({ message: 'Logged out' });
});

// tasks endpoints
app.get('/api/tasks', authMiddleware, (req, res) => {
  const tasksStmt = db.prepare('SELECT * FROM tasks WHERE user_id = ? ORDER BY created_at DESC');
  const tasks = tasksStmt.all(req.user.id);
  tasks.forEach(task => {
    task.subtasks = JSON.parse(task.subtasks || '[]');
  });
  res.json(tasks);
});

app.post('/api/tasks', authMiddleware, (req, res) => {
  const { title, description, priority, dueDate, reminderTime, category, recurring, subtasks } = req.body;
  if (!title || title.trim().length === 0) return res.status(400).json({ message: 'Title required' });

  const insertStmt = db.prepare(
    `INSERT INTO tasks (user_id,title,description,priority,due_date,reminder_time,category,completed,reminded,recurring,subtasks,time_spent)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  const result = insertStmt.run(
    req.user.id, title.trim(), description?.trim() || '', priority || 'medium', dueDate || '', reminderTime || '', category || 'other', 0, 0, recurring ? 1 : 0, JSON.stringify(subtasks || []), 0
  );

  const taskStmt = db.prepare('SELECT * FROM tasks WHERE id = ?');
  const task = taskStmt.get(result.lastInsertRowid);
  task.subtasks = JSON.parse(task.subtasks || '[]');
  res.json(task);
});

app.put('/api/tasks/:id', authMiddleware, (req, res) => {
  const { id } = req.params;
  const existingStmt = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?');
  const existing = existingStmt.get(id, req.user.id);
  if (!existing) return res.status(404).json({ message: 'Task not found' });

  const { title, description, priority, dueDate, reminderTime, category, completed, reminded, recurring, subtasks, timeSpent } = req.body;
  const wasCompleted = existing.completed;
  const isNowCompleted = completed ? 1 : 0;

  const updateStmt = db.prepare(
    `UPDATE tasks SET title=?,description=?,priority=?,due_date=?,reminder_time=?,category=?,completed=?,reminded=?,recurring=?,subtasks=?,time_spent=? WHERE id=?`
  );
  updateStmt.run(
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
  );

  // Handle recurring tasks
  if (!wasCompleted && isNowCompleted && existing.recurring) {
    const nextDueDate = calculateNextDueDate(existing.due_date);
    const insertRecurringStmt = db.prepare(
      `INSERT INTO tasks (user_id,title,description,priority,due_date,reminder_time,category,completed,reminded,recurring,subtasks,time_spent)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    );
    insertRecurringStmt.run(
      req.user.id, existing.title, existing.description, existing.priority, nextDueDate, existing.reminder_time, existing.category, 0, 0, 1, existing.subtasks, 0
    );
  }

  const updatedStmt = db.prepare('SELECT * FROM tasks WHERE id = ?');
  const updated = updatedStmt.get(id);
  updated.subtasks = JSON.parse(updated.subtasks || '[]');
  res.json(updated);
});

app.delete('/api/tasks/:id', authMiddleware, (req, res) => {
  const { id } = req.params;
  const deleteStmt = db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?');
  deleteStmt.run(id, req.user.id);
  res.json({ success: true });
});

// tasks stats endpoint
app.get('/api/tasks/stats', authMiddleware, (req, res) => {
  const totalStmt = db.prepare('SELECT COUNT(*) as count FROM tasks WHERE user_id = ?');
  const total = totalStmt.get(req.user.id);
  const completedStmt = db.prepare('SELECT COUNT(*) as count FROM tasks WHERE user_id = ? AND completed = 1');
  const completed = completedStmt.get(req.user.id);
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
app.get('/api/notes', authMiddleware, (req, res) => {
  const notesStmt = db.prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY created_at DESC');
  const notes = notesStmt.all(req.user.id);
  res.json(notes);
});

app.post('/api/notes', authMiddleware, (req, res) => {
  const { title, content } = req.body;
  if (!title || title.trim().length === 0) return res.status(400).json({ message: 'Title required' });

  const insertStmt = db.prepare('INSERT INTO notes (user_id, title, content) VALUES (?,?,?)');
  const result = insertStmt.run(req.user.id, title.trim(), content?.trim() || '');
  const noteStmt = db.prepare('SELECT * FROM notes WHERE id = ?');
  const note = noteStmt.get(result.lastInsertRowid);
  res.json(note);
});

app.delete('/api/notes/:id', authMiddleware, (req, res) => {
  const { id } = req.params;
  const deleteStmt = db.prepare('DELETE FROM notes WHERE id = ? AND user_id = ?');
  deleteStmt.run(id, req.user.id);
  res.json({ success: true });
});

// goals endpoints
app.get('/api/goals', authMiddleware, (req, res) => {
  const goalsStmt = db.prepare('SELECT * FROM goals WHERE user_id = ? ORDER BY created_at DESC');
  const goals = goalsStmt.all(req.user.id);
  res.json(goals);
});

app.post('/api/goals', authMiddleware, (req, res) => {
  const { title, description, targetDate } = req.body;
  if (!title || title.trim().length === 0) return res.status(400).json({ message: 'Title required' });

  const insertStmt = db.prepare('INSERT INTO goals (user_id, title, description, target_date, completed) VALUES (?,?,?,?,?)');
  const result = insertStmt.run(req.user.id, title.trim(), description?.trim() || '', targetDate || '', 0);
  const goalStmt = db.prepare('SELECT * FROM goals WHERE id = ?');
  const goal = goalStmt.get(result.lastInsertRowid);
  res.json(goal);
});

app.put('/api/goals/:id', authMiddleware, (req, res) => {
  const { id } = req.params;
  const existingStmt = db.prepare('SELECT * FROM goals WHERE id = ? AND user_id = ?');
  const existing = existingStmt.get(id, req.user.id);
  if (!existing) return res.status(404).json({ message: 'Goal not found' });

  const { title, description, targetDate, completed } = req.body;
  const updateStmt = db.prepare('UPDATE goals SET title=?, description=?, target_date=?, completed=? WHERE id=?');
  updateStmt.run(
    title ?? existing.title,
    description ?? existing.description,
    targetDate ?? existing.target_date,
    completed ? 1 : 0,
    id
  );
  const updatedStmt = db.prepare('SELECT * FROM goals WHERE id = ?');
  const updated = updatedStmt.get(id);
  res.json(updated);
});

app.delete('/api/goals/:id', authMiddleware, (req, res) => {
  const { id } = req.params;
  const deleteStmt = db.prepare('DELETE FROM goals WHERE id = ? AND user_id = ?');
  deleteStmt.run(id, req.user.id);
  res.json({ success: true });
});

// goals weekly stats endpoint
app.get('/api/goals/weekly-stats', authMiddleware, (req, res) => {
  const now = new Date();
  const dayOfWeek = now.getDay();
  const startOfWeek = new Date(now);
  startOfWeek.setDate(now.getDate() - dayOfWeek);
  startOfWeek.setHours(0, 0, 0, 0);
  const endOfWeek = new Date(startOfWeek);
  endOfWeek.setDate(startOfWeek.getDate() + 7);

  const weekStart = startOfWeek.toISOString().split('T')[0];
  const weekEnd = endOfWeek.toISOString().split('T')[0];

  const allWeeklyStmt = db.prepare('SELECT COUNT(*) as count FROM goals WHERE user_id = ? AND target_date >= ? AND target_date < ?');
  const allWeekly = allWeeklyStmt.get(req.user.id, weekStart, weekEnd);
  const completedWeeklyStmt = db.prepare('SELECT COUNT(*) as count FROM goals WHERE user_id = ? AND completed = 1 AND target_date >= ? AND target_date < ?');
  const completedWeekly = completedWeeklyStmt.get(req.user.id, weekStart, weekEnd);

  res.json({
    total: allWeekly?.count || 0,
    completed: completedWeekly?.count || 0
  });
});

// habits endpoints
app.get('/api/habits', authMiddleware, (req, res) => {
  const habitsStmt = db.prepare('SELECT * FROM habits WHERE user_id = ? ORDER BY created_at DESC');
  const habits = habitsStmt.all(req.user.id);
  habits.forEach(habit => {
    habit.completed_dates = JSON.parse(habit.completed_dates || '[]');
  });
  res.json(habits);
});

app.post('/api/habits', authMiddleware, (req, res) => {
  const { title, description, frequency, completed_dates, streak } = req.body;
  if (!title || title.trim().length === 0) return res.status(400).json({ message: 'Title required' });

  const insertStmt = db.prepare('INSERT INTO habits (user_id, title, description, frequency, completed_dates, streak) VALUES (?,?,?,?,?,?)');
  const result = insertStmt.run(req.user.id, title.trim(), description?.trim() || '', frequency || 'daily', JSON.stringify(completed_dates || []), streak || 0);
  const habitStmt = db.prepare('SELECT * FROM habits WHERE id = ?');
  const habit = habitStmt.get(result.lastInsertRowid);
  habit.completed_dates = JSON.parse(habit.completed_dates || '[]');
  res.json(habit);
});

app.put('/api/habits/:id', authMiddleware, (req, res) => {
  const { id } = req.params;
  const existingStmt = db.prepare('SELECT * FROM habits WHERE id = ? AND user_id = ?');
  const existing = existingStmt.get(id, req.user.id);
  if (!existing) return res.status(404).json({ message: 'Habit not found' });

  const { title, description, frequency, completed_dates, streak } = req.body;
  const updateStmt = db.prepare('UPDATE habits SET title=?, description=?, frequency=?, completed_dates=?, streak=? WHERE id=?');
  updateStmt.run(
    title ?? existing.title,
    description ?? existing.description,
    frequency ?? existing.frequency,
    completed_dates ? JSON.stringify(completed_dates) : existing.completed_dates,
    streak ?? existing.streak,
    id
  );
  const updatedStmt = db.prepare('SELECT * FROM habits WHERE id = ?');
  const updated = updatedStmt.get(id);
  updated.completed_dates = JSON.parse(updated.completed_dates || '[]');
  res.json(updated);
});

app.delete('/api/habits/:id', authMiddleware, (req, res) => {
  const { id } = req.params;
  const deleteStmt = db.prepare('DELETE FROM habits WHERE id = ? AND user_id = ?');
  deleteStmt.run(id, req.user.id);
  res.json({ success: true });
});

// time tracking endpoints
app.post('/api/time/start/:taskId', authMiddleware, (req, res) => {
  const { taskId } = req.params;
  const taskStmt = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?');
  const task = taskStmt.get(taskId, req.user.id);
  if (!task) return res.status(404).json({ message: 'Task not found' });

  const insertStmt = db.prepare('INSERT INTO time_entries (user_id, task_id, start_time) VALUES (?,?,?)');
  const result = insertStmt.run(req.user.id, taskId, new Date().toISOString());
  res.json({ id: result.lastInsertRowid });
});

app.post('/api/time/stop/:entryId', authMiddleware, (req, res) => {
  const { entryId } = req.params;
  const entryStmt = db.prepare('SELECT * FROM time_entries WHERE id = ? AND user_id = ?');
  const entry = entryStmt.get(entryId, req.user.id);
  if (!entry) return res.status(404).json({ message: 'Time entry not found' });

  const endTime = new Date();
  const startTime = new Date(entry.start_time);
  const duration = Math.floor((endTime - startTime) / 1000); // seconds

  const updateStmt = db.prepare('UPDATE time_entries SET end_time=?, duration=? WHERE id=?');
  updateStmt.run(endTime.toISOString(), duration, entryId);

  // Update task time_spent
  const taskUpdateStmt = db.prepare('UPDATE tasks SET time_spent = time_spent + ? WHERE id = ?');
  taskUpdateStmt.run(duration, entry.task_id);

  res.json({ duration });
});

app.get('/api/time/entries/:taskId', authMiddleware, (req, res) => {
  const { taskId } = req.params;
  const entriesStmt = db.prepare('SELECT * FROM time_entries WHERE task_id = ? AND user_id = ? ORDER BY start_time DESC');
  const entries = entriesStmt.all(taskId, req.user.id);
  res.json(entries);
});

// today's focus sessions count
app.get('/api/time/today-sessions', authMiddleware, (req, res) => {
  const today = new Date().toISOString().split('T')[0];
  const sessionsStmt = db.prepare('SELECT COUNT(*) as count FROM time_entries WHERE user_id = ? AND DATE(start_time) = ?');
  const sessions = sessionsStmt.get(req.user.id, today);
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