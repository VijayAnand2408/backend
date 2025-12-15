# Project Service

Microservice for managing projects in DB Insight Studio.

## Port: 3011

## Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | /health | Health check |
| GET | /projects | List all projects |
| GET | /projects/:id | Get project by ID |
| POST | /projects | Create new project |
| PUT | /projects/:id | Update project |
| DELETE | /projects/:id | Delete project |
| PATCH | /projects/:id/status | Update project status |

## Development

```bash
# Install dependencies
npm install

# Run in development mode
npm run dev

# Build
npm run build

# Start production
npm start
```
