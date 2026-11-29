import { Link } from 'react-router-dom';
import { PlusCircle } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { ComplaintTable } from '../components/Complaints.jsx';

import { t } from '../lib/i18n.jsx';
export default function ComplaintsPage() {
  const { user } = useAuth();
  const head = {
    citizen: ['My complaints', 'Every issue you have reported, with its live status.'],
    admin: ['Complaint management', 'Search, filter and review every complaint across the city.'],
    staff: ['Assigned complaints', `Complaints routed to ${user.department_name || 'your department'}.`],
  }[user.role];
  const cta = <Link className="btn btn-accent" to="/app/complaints/new"><PlusCircle aria-hidden />{t('Report an issue')}</Link>;
  return (
    <>
      <div className="page-head">
        <div><h1>{head[0]}</h1><p>{head[1]}</p></div>
        <span className="spacer" />
        {user.role === 'citizen' && cta}
      </div>
      <ComplaintTable emptyAction={user.role === 'citizen' ? cta : null} />
    </>
  );
}
