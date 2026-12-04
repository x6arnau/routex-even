import { AppShell, Card, ScreenHeader } from 'even-toolkit/web';

export default function App() {
  return (
    <AppShell header={<ScreenHeader title="Routex" />}>
      <div className="px-3 pt-4 pb-8">
        <Card>
          <p className="text-[15px] text-text-dim">
            Open the Even app on your phone to project this app onto the G2 glasses.
          </p>
        </Card>
      </div>
    </AppShell>
  );
}
