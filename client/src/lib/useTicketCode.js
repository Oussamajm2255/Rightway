import { useRef, useState } from 'react';
import { cleanTicketCode, isTicketCode, TICKET_LENGTH } from './ticketCode';

/**
 * State of a ticket code being typed or scanned.
 * check(code) runs once the code is complete and returns the ticket state:
 * { status: 'ok' | 'refused', message, ... }.
 */
export default function useTicketCode(check) {
  const [code, setCode] = useState('');
  const [ticket, setTicket] = useState({ status: 'empty' }); // empty | checking | ok | refused
  const latestCode = useRef('');

  async function runCheck(value) {
    setTicket({ status: 'checking', message: 'Vérification du ticket…' });
    const next = await check(value);
    if (latestCode.current === value) setTicket(next);
  }

  function changeCode(raw) {
    const value = cleanTicketCode(raw);
    if (value === latestCode.current) return;
    latestCode.current = value;
    setCode(value);
    if (value.length < TICKET_LENGTH) setTicket({ status: 'empty' });
    else if (!isTicketCode(value)) setTicket({ status: 'refused', message: 'Le code doit commencer par EL suivi de 6 chiffres.' });
    else runCheck(value);
  }

  return { code, ticket, changeCode, recheck: () => runCheck(latestCode.current) };
}
