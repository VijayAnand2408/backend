/**
 * Date utilities using moment
 */

import moment from 'moment';

/**
 * Format a date using moment
 */
export const formatDate = (date?: Date | string | number, format: string = 'YYYY-MM-DDTHH:mm:ss.SSS'): string => {
    return moment(date).format(format);
};

/**
 * Get current timestamp in ISO format
 */
export const now = (): string => moment().toISOString();

/**
 * Get current timestamp formatted
 */
export const nowFormatted = (format: string = 'YYYY-MM-DDTHH:mm:ss.SSS'): string => {
    return moment().format(format);
};

/**
 * Calculate time difference from now
 */
export const fromNow = (date: Date | string | number): string => {
    return moment(date).fromNow();
};

/**
 * Calculate time until a date
 */
export const toNow = (date: Date | string | number): string => {
    return moment(date).toNow();
};

/**
 * Check if date is before another
 */
export const isBefore = (date1: Date | string, date2: Date | string): boolean => {
    return moment(date1).isBefore(moment(date2));
};

/**
 * Check if date is after another
 */
export const isAfter = (date1: Date | string, date2: Date | string): boolean => {
    return moment(date1).isAfter(moment(date2));
};

/**
 * Add time to date
 */
export const addTime = (
    date: Date | string,
    amount: number,
    unit: moment.unitOfTime.DurationConstructor
): Date => {
    return moment(date).add(amount, unit).toDate();
};

/**
 * Subtract time from date
 */
export const subtractTime = (
    date: Date | string,
    amount: number,
    unit: moment.unitOfTime.DurationConstructor
): Date => {
    return moment(date).subtract(amount, unit).toDate();
};

/**
 * Get start of a time period
 */
export const startOf = (date: Date | string, unit: moment.unitOfTime.StartOf): Date => {
    return moment(date).startOf(unit).toDate();
};

/**
 * Get end of a time period
 */
export const endOf = (date: Date | string, unit: moment.unitOfTime.StartOf): Date => {
    return moment(date).endOf(unit).toDate();
};

/**
 * Parse date string
 */
export const parseDate = (dateString: string, format?: string): Date => {
    return format ? moment(dateString, format).toDate() : moment(dateString).toDate();
};

/**
 * Calculate duration between two dates in milliseconds
 */
export const durationMs = (start: Date | string, end: Date | string): number => {
    return moment(end).diff(moment(start));
};

/**
 * Human-readable duration
 */
export const humanDuration = (start: Date | string, end: Date | string): string => {
    const duration = moment.duration(moment(end).diff(moment(start)));
    return duration.humanize();
};

export { moment };
