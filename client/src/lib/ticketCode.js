// Printed on every store ticket: EL + commercial number + sequence, e.g. EL010001
export const TICKET_LENGTH = 8;

export const cleanTicketCode = (value) => value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, TICKET_LENGTH);

export const isTicketCode = (value) => /^EL\d{6}$/.test(value);
