import { Project } from '@db-insight/db-library';
import type { ProjectStatus } from '@db-insight/db-library';
import { v4 as uuidv4 } from 'uuid';
import axios from 'axios';
import { envConfig } from '../config/env.config.js';

export interface CreateProjectDto {
    name: string;
    description?: string;
    userId: string | null;
}

export interface UpdateProjectDto {
    name?: string;
    description?: string;
    status?: ProjectStatus;
    schema?: Record<string, unknown> | null;
    originalSchema?: Record<string, unknown> | null;
    editedSchema?: Record<string, unknown> | null;
    issues?: unknown[] | null;
    filePath?: string | null;
    message?: string | null;
    dbType?: string | null;
    dbVersion?: string | null;
    lastSchemaSync?: Date | null;
}

export interface ProjectSummary {
    id: string;
    name: string;
    status: ProjectStatus;
    tableCount: number;
    createdAt: Date;
    updatedAt: Date;
}

export class ProjectService {
    /**
     * Get all projects for a user
     */
    async getAllProjects(userId?: string): Promise<ProjectSummary[]> {
        const where = userId ? { userId } : {};
        const projects = await Project.findAll({
            where,
            order: [['createdAt', 'DESC']],
            attributes: ['id', 'name', 'status', 'schema', 'createdAt', 'updatedAt'],
        });

        return projects.map((project) => {
            const schema = project.schema as { tables?: unknown[] } | null;
            return {
                id: project.id,
                name: project.name,
                status: project.status,
                tableCount: schema?.tables?.length || 0,
                createdAt: project.createdAt,
                updatedAt: project.updatedAt,
            };
        });
    }

    /**
     * Get a project by ID with schema from catalog-service
     */
    async getProjectById(projectId: string) {
        const project = await Project.findByPk(projectId);

        if (!project) {
            return null;
        }

        // If project has no schema in DB, try to fetch from catalog-service
        if (!project.schema) {
            try {
                const catalogResponse = await axios.get(
                    `${envConfig.services.catalogService}/catalog/tables/${projectId}`
                );

                if (catalogResponse.data.success && catalogResponse.data.data?.length > 0) {
                    const tables = catalogResponse.data.data;

                    // Fetch columns for each table
                    const tablesWithColumns = await Promise.all(
                        tables.map(async (table: { id: string; name: string; schemaName: string | null }) => {
                            try {
                                const columnsResponse = await axios.get(
                                    `${envConfig.services.catalogService}/catalog/columns/${table.id}`
                                );
                                return {
                                    ...table,
                                    columns: columnsResponse.data.data || [],
                                };
                            } catch {
                                return { ...table, columns: [] };
                            }
                        })
                    );

                    // Build schema object and update project
                    const schema = { tables: tablesWithColumns };
                    await project.update({ schema });

                    return project.reload();
                }
            } catch {
                // Catalog service unavailable, return project as-is
            }
        }

        return project;
    }

    /**
     * Create a new project
     */
    async createProject(data: CreateProjectDto) {
        const project = await Project.create({
            id: uuidv4(),
            name: data.name,
            description: data.description || null,
            userId: data.userId,
            status: 'idle',
            schema: null,
            editedSchema: null,
            filePath: null,
            message: null,
            dbType: null,
            dbVersion: null,
        });

        return project;
    }

    /**
     * Update a project
     */
    async updateProject(projectId: string, data: UpdateProjectDto) {
        const project = await Project.findByPk(projectId);

        if (!project) {
            return null;
        }

        const updateData: Partial<Record<string, unknown>> = {};

        if (data.name !== undefined) updateData.name = data.name;
        if (data.description !== undefined) updateData.description = data.description;
        if (data.status !== undefined) updateData.status = data.status;
        if (data.schema !== undefined) updateData.schema = data.schema;
        if (data.originalSchema !== undefined) updateData.originalSchema = data.originalSchema;
        if (data.editedSchema !== undefined) updateData.editedSchema = data.editedSchema;
        if (data.issues !== undefined) updateData.issues = data.issues;
        if (data.filePath !== undefined) updateData.filePath = data.filePath;
        if (data.message !== undefined) updateData.message = data.message;
        if (data.dbType !== undefined) updateData.dbType = data.dbType;
        if (data.dbVersion !== undefined) updateData.dbVersion = data.dbVersion;
        if (data.lastSchemaSync !== undefined) updateData.lastSchemaSync = data.lastSchemaSync;

        await project.update(updateData);
        return project;
    }

    /**
     * Delete a project
     */
    async deleteProject(projectId: string): Promise<boolean> {
        const project = await Project.findByPk(projectId);

        if (!project) {
            return false;
        }

        await project.destroy();
        return true;
    }

    /**
     * Update project status
     */
    async updateProjectStatus(
        projectId: string,
        status: ProjectStatus,
        message?: string,
    ) {
        return this.updateProject(projectId, { status, message });
    }
}
