import { Router } from 'express';
import { ProjectController } from '../controllers/project.controller.js';

const router = Router();
const projectController = new ProjectController();

// GET /projects - List all projects
router.get('/', projectController.getProjects);

// GET /projects/:id - Get project by ID
router.get('/:id', projectController.getProjectById);

// POST /projects - Create new project
router.post('/', projectController.createProject);

// PUT /projects/:id - Update project
router.put('/:id', projectController.updateProject);

// DELETE /projects/:id - Delete project
router.delete('/:id', projectController.deleteProject);

// PATCH /projects/:id/status - Update project status
router.patch('/:id/status', projectController.updateProjectStatus);

// POST /projects/:id/test-connection - Test database connection
router.post('/:id/test-connection', projectController.testConnection);

// POST /projects/:id/connect - Connect to database and extract schema
router.post('/:id/connect', projectController.connectDatabase);

// POST /projects/:id/sync-schema - Re-sync schema from connected database
router.post('/:id/sync-schema', projectController.syncSchema);

// GET /projects/:id/connection - Get connection credentials for a project
router.get('/:id/connection', projectController.getConnection);

// GET /projects/:id/connection-status - Get live connection health status
router.get('/:id/connection-status', projectController.getConnectionStatus);

// GET /projects/:id/table-metadata - Get table metadata with aliases for intent classification
router.get('/:id/table-metadata', projectController.getTableMetadata);

export default router;
