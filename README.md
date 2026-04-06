# Life Admin Manager Backend

A Node.js/Express backend for the Life Admin Manager app with SQLite database.

## 🚀 Quick Deployment

### Option 1: Render (Recommended - 10 minutes)
1. Go to [render.com](https://render.com) and create account
2. Click "New +" → "Web Service" → Connect GitHub repo
3. Select your repository and configure:
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
4. Set environment variables:
   - `JWT_SECRET`: Your secret key (make it long and random)
   - `NODE_ENV`: `production`
   - `PORT`: `10000`
5. Deploy! Your app gets a `*.onrender.com` URL with HTTPS

### Option 2: Vercel
1. Go to [vercel.com](https://vercel.com) and sign up
2. Click "New Project" → "Import GitHub repo"
3. Vercel auto-detects your Node.js app and deploys
4. Set environment variables in Vercel dashboard
5. Deploy automatically

### Option 3: Local Docker
```bash
# Build and run with Docker
docker-compose up --build
```

See [DEPLOYMENT.md](../DEPLOYMENT.md) for detailed deployment guides.

## Local Development Setup

1. Install dependencies:
   ```bash
   npm install
   ```

2. Start the server:
   ```bash
   npm start
   # or for development
   npm run dev
   ```

Server runs on http://localhost:4000

## Environment Variables

Create a `.env` file:

```env
JWT_SECRET=your_super_secret_jwt_key_here
PORT=4000
NODE_ENV=development
```

## How to Access the App

### Desktop:
- Open browser and go to: `http://localhost:4000/`
- **DO NOT** double-click the HTML file or open it directly

### Mobile:
- Find your computer's IP: Run `ipconfig` in Command Prompt, look for IPv4 Address
- On mobile browser: `http://[YOUR_IP]:4000/`

### Important Notes:
- The app must be accessed through the server URL, not by opening HTML files directly
- If you get "File not found" errors, you're opening the file incorrectly
- Make sure the server is running before accessing the app

## API Endpoints

### Authentication
- `POST /api/register` - Register new user
- `POST /api/login` - Login user
- `GET /api/user` - Get current user info
- `POST /api/logout` - Logout (optional)

### Tasks
- `GET /api/tasks` - Get all user tasks
- `POST /api/tasks` - Create new task
- `PUT /api/tasks/:id` - Update task
- `DELETE /api/tasks/:id` - Delete task
- `GET /api/tasks/stats` - Get task statistics

### Goals
- `GET /api/goals` - Get all user goals
- `POST /api/goals` - Create new goal
- `PUT /api/goals/:id` - Update goal
- `DELETE /api/goals/:id` - Delete goal

### Habits
- `GET /api/habits` - Get all user habits
- `POST /api/habits` - Create new habit
- `PUT /api/habits/:id` - Update habit
- `DELETE /api/habits/:id` - Delete habit

### Time Tracking
- `POST /api/time/start/:taskId` - Start timer for task
- `POST /api/time/stop/:entryId` - Stop timer
- `GET /api/time/entries/:taskId` - Get time entries for task

### Health
- `GET /api/health` - Health check

## Database

Uses SQLite with tables:
- `users` - User accounts
- `tasks` - User tasks (with subtasks, recurring, time tracking)
- `notes` - User notes
- `goals` - User goals
- `habits` - User habits
- `time_entries` - Time tracking entries

## Security

- JWT authentication
- Password hashing with bcrypt
- Input validation
- CORS enabled