import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';

import { DemoActivityPage } from './DemoActivityPage';

import { weekOf } from '@/features/attivita/week';

function renderActivity() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DemoActivityPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Attività M2', () => {
  it('mostra calendario, pratica dimostrativa e stati delle attività', async () => {
    renderActivity();

    expect(await screen.findByRole('heading', { name: 'Attività' })).toBeInTheDocument();
    expect(screen.getByText('Scadenze, pratiche e prossimi impegni')).toBeInTheDocument();
    expect(screen.getByText('Cooperativa Esempio')).toBeInTheDocument();
    expect(screen.getByText('4 scadenze')).toBeInTheDocument();
    expect(screen.getByText('2 pratiche')).toBeInTheDocument();
    expect(screen.getByText('Pratica di esempio 2027')).toBeInTheDocument();
    expect(screen.getByText('Scaduta')).toBeInTheDocument();
    expect(screen.getByText('Tra 4 giorni')).toBeInTheDocument();
    expect(screen.getByText('Completata')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Da fare' })).toBeInTheDocument();
    expect(screen.getByText('Da fare', { selector: '.activity-todo__badge' })).toBeInTheDocument();
    expect(screen.queryByText(/TerreFVG/i)).not.toBeInTheDocument();
  });

  it('cambia giorno in modo locale e reversibile', async () => {
    const user = userEvent.setup();
    renderActivity();

    await screen.findByRole('heading', { name: 'Attività' });
    const week = weekOf(new Date());
    const other = week.find((day) => !day.isToday);
    expect(other).toBeDefined();

    await user.click(screen.getByRole('button', { name: `${other!.letter} ${other!.day}` }));
    expect(screen.getByText('Nessuna pratica in evidenza per questo giorno.')).toBeInTheDocument();

    const today = week.find((day) => day.isToday)!;
    await user.click(screen.getByRole('button', { name: `${today.letter} ${today.day}` }));
    expect(screen.getByText('Pratica di esempio 2027')).toBeInTheDocument();
  });

  it('mostra uno stato provvisorio sul dettaglio pratica', async () => {
    const user = userEvent.setup();
    renderActivity();

    await screen.findByText('Pratica di esempio 2027');
    await user.click(screen.getByRole('button', { name: /Pratica di esempio 2027/ }));
    expect(
      screen.getByText('Il dettaglio della pratica è provvisorio: nessuna modifica viene salvata.'),
    ).toBeInTheDocument();
  });
});
