import { LearningExample } from '@db-insight/db-library';
import type { UserFeedback } from '@db-insight/db-library';
import { v4 as uuidv4 } from 'uuid';

export interface RecordExampleDto {
    projectId: string;
    question: string;
    sqlQuery: string;
    wasSuccessful?: boolean;
    executionTimeMs?: number;
}

export class LearningService {
    async recordExample(data: RecordExampleDto) {
        return LearningExample.create({
            id: uuidv4(),
            projectId: data.projectId,
            question: data.question,
            sqlQuery: data.sqlQuery,
            wasSuccessful: data.wasSuccessful ?? true,
            executionTimeMs: data.executionTimeMs || null,
            userFeedback: null,
        });
    }

    async recordFeedback(exampleId: string, feedback: UserFeedback) {
        const example = await LearningExample.findByPk(exampleId);
        if (!example) return null;
        await example.update({ userFeedback: feedback });
        return example;
    }

    async getExamples(projectId: string, limit = 10) {
        return LearningExample.findAll({
            where: { projectId, wasSuccessful: true },
            order: [['createdAt', 'DESC']],
            limit,
        });
    }

    async getSimilarExamples(projectId: string, question: string, limit = 5) {
        // Simple keyword-based matching for now
        const keywords = question.toLowerCase().split(/\s+/).filter(w => w.length > 3);
        const examples = await LearningExample.findAll({
            where: { projectId, wasSuccessful: true },
            order: [['createdAt', 'DESC']],
            limit: 50,
        });

        return examples
            .map(e => ({ example: e, score: keywords.filter(k => e.question.toLowerCase().includes(k)).length }))
            .filter(e => e.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
            .map(e => e.example);
    }
}
