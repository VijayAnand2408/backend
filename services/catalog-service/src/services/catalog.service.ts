import { SchemaTable, SchemaColumn } from '@db-insight/db-library';
import { v4 as uuidv4 } from 'uuid';

export interface CreateTableDto {
    projectId: string;
    name: string;
    schemaName?: string;
    description?: string;
}

export interface CreateColumnDto {
    tableId: string;
    name: string;
    dataType: string;
    isNullable?: boolean;
    isPrimaryKey?: boolean;
    isForeignKey?: boolean;
    ordinalPosition: number;
}

export class CatalogService {
    async getTables(projectId: string) {
        return SchemaTable.findAll({ where: { projectId }, order: [['name', 'ASC']] });
    }

    async getTableById(tableId: string) {
        return SchemaTable.findByPk(tableId, { include: [{ model: SchemaColumn, as: 'columns' }] });
    }

    async createTable(data: CreateTableDto) {
        return SchemaTable.create({
            id: uuidv4(), projectId: data.projectId, name: data.name,
            schemaName: data.schemaName || null, description: data.description || null,
            rowCount: null, metadata: null
        });
    }

    async deleteTable(tableId: string) {
        await SchemaColumn.destroy({ where: { tableId } });
        return SchemaTable.destroy({ where: { id: tableId } });
    }

    async getColumns(tableId: string) {
        return SchemaColumn.findAll({ where: { tableId }, order: [['ordinalPosition', 'ASC']] });
    }

    async createColumn(data: CreateColumnDto) {
        return SchemaColumn.create({
            id: uuidv4(), tableId: data.tableId, name: data.name, dataType: data.dataType,
            isNullable: data.isNullable ?? true, isPrimaryKey: data.isPrimaryKey ?? false,
            isForeignKey: data.isForeignKey ?? false, ordinalPosition: data.ordinalPosition,
            defaultValue: null, referencesTable: null, referencesColumn: null, description: null
        });
    }

    async bulkCreateTables(projectId: string, tables: Array<{ name: string; schemaName?: string; columns: CreateColumnDto[] }>) {
        for (const table of tables) {
            const schemaTable = await this.createTable({ projectId, name: table.name, schemaName: table.schemaName });
            for (const col of table.columns) {
                await this.createColumn({ ...col, tableId: schemaTable.id });
            }
        }
        return this.getTables(projectId);
    }
}
