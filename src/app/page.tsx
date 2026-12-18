import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { esCelular } from '@/lib/dispositivo';

export default async function RootPage() {
  redirect(esCelular(await headers()) ? '/panel' : '/dashboard');
}
