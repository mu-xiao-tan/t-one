import { useMatch, useParams } from 'react-router';
import { InventoryDetailDrawer } from '../inventory/detail.js';

export default function HomeRenewalDetail() {
  const { id = '' } = useParams();
  const server = useMatch('/renewals/servers/:id');
  return (
    <InventoryDetailDrawer
      kind={server ? 'servers' : 'domains'}
      id={id}
      fromHome
    />
  );
}
