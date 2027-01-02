import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { LogOut } from 'lucide-react';
import { AuthProvider, usePermissions } from './context/AuthContext';
import { Layout } from './components/Layout';
import { DashboardPage } from './pages/Dashboard';
import { ClientsPage } from './pages/Clients';
import { ProjectsPage } from './pages/Projects';
import { TasksPage } from './pages/Tasks';
import { SocialPage } from './pages/Social';
import { OutreachPage } from './pages/Outreach';
import { QuotesInvoicesPage } from './pages/QuotesInvoices';
import { RenewalsPage } from './pages/Renewals';
import { ExpensesPage } from './pages/Expenses';
import { ContractsPage } from './pages/Contracts';
import { RolesPage } from './pages/Roles';
import { SettingsPage } from './pages/Settings';
import { PublicInvoicePage } from './pages/PublicInvoice';
import { PublicContractPage } from './pages/PublicContract';
import { Button } from './components/Ui';

function InternalWorkspace() {
  const { loading, error, me, refreshMe, signOut } = usePermissions();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F7F5] text-sm text-[#52525B]">
        Loading Avunor Studio Ops…
      </div>
    );
  }

  if (error || !me) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F7F5] px-4">
        <div className="max-w-md rounded-[12px] border border-[#E5E5E0] bg-white p-8 text-center">
          <h1 className="studio-heading text-lg font-semibold text-[#111827]">
            Unable to load workspace
          </h1>
          <p className="mt-2 text-sm text-[#52525B]">
            {error ?? 'Your studio session could not be initialized.'}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <Button onClick={() => void refreshMe()}>Retry</Button>
            <Button variant="secondary" onClick={() => void signOut()}>
              <LogOut className="h-3.5 w-3.5" />
              Sign Out / Switch Account
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <Layout>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/clients" element={<ClientsPage />} />
        <Route path="/projects" element={<ProjectsPage />} />
        <Route path="/tasks" element={<TasksPage />} />
        <Route path="/documents" element={<QuotesInvoicesPage />} />
        <Route path="/renewals" element={<RenewalsPage />} />
        <Route path="/expenses" element={<ExpensesPage />} />
        <Route path="/contracts" element={<ContractsPage />} />
        <Route path="/social" element={<SocialPage />} />
        <Route path="/outreach" element={<OutreachPage />} />
        <Route path="/roles" element={<RolesPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/invoice/:token" element={<PublicInvoicePage />} />
        <Route path="/contract/:token" element={<PublicContractPage />} />
        <Route
          path="/*"
          element={
            <AuthProvider>
              <InternalWorkspace />
            </AuthProvider>
          }
        />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
