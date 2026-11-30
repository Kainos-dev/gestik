import { redirect } from 'next/navigation';

export default async function RutaAnterior({
    searchParams,
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const query = new URLSearchParams();
    for (const [nombre, valor] of Object.entries(await searchParams)) {
        for (const elemento of Array.isArray(valor) ? valor : valor === undefined ? [] : [valor]) {
            query.append(nombre, elemento);
        }
    }
    query.set('tab', 'servicios');
    redirect(`/clientes-y-servicios?${query}`);
}
