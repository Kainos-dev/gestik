// src/features/servicios/components/servicio-form.tsx
"use client";

import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useTransition } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";

import {
  ServicioSchema,
  ServicioFormInput,
  ServicioInput,
  TIPOS_SERVICIO,
  FRECUENCIAS_SERVICIO,
  ESTADOS_SERVICIO,
} from "../schema";
import { crearServicio, editarServicio } from "../actions";
import { Servicio } from "../types";
import { Cliente } from "@/features/clients/types";
import { MONEDAS } from "@/lib/moneda";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ImporteInterpretadoCampo } from '@/components/shared/importe-interpretado';
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  TIPO_SERVICIO_LABELS,
  FRECUENCIA_LABELS,
  DIA_DE_COBRO_LABELS,
  ESTADO_STYLES,
} from "@/lib/constants";
import { ClienteColorDot } from "@/components/shared/cliente-color-dot";
import { DatePicker } from "@/components/shared/date-picker";

interface ServicioFormProps {
  clientes: Cliente[]; // para poblar el selector
  servicio?: Servicio; // si viene, es edición
  clienteIdFijo?: string; // cuando se crea desde el detalle de un cliente puntual
  onSuccess?: () => void;
}

export function ServicioForm({
  clientes,
  servicio,
  clienteIdFijo,
  onSuccess,
}: ServicioFormProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const esEdicion = Boolean(servicio);

  const {
    register,
    handleSubmit,
    control,
    watch,
    formState: { errors },
  } = useForm<ServicioFormInput, undefined, ServicioInput>({
    resolver: zodResolver(ServicioSchema),
    defaultValues: {
      clienteId: servicio?.clienteId ?? clienteIdFijo ?? "",
      tipo: servicio?.tipo ?? "DESARROLLO_WEB",
      nombrePersonalizado: servicio?.nombrePersonalizado ?? "",
      precio: servicio?.precio ?? 0,
      moneda: servicio?.moneda ?? "ARS",
      frecuencia: servicio?.frecuencia ?? "MENSUAL",
      fechaInicio: servicio?.fechaInicio ?? new Date(),
      venceFinDeMes: servicio?.venceFinDeMes ?? false,
      estado: servicio?.estado,
    },
  });

  const tipoSeleccionado = watch("tipo");
  const frecuenciaSeleccionada = watch("frecuencia");

  function onSubmit(data: ServicioInput) {
    startTransition(async () => {
      try {
        if (esEdicion && servicio) {
          await editarServicio(servicio.id, data);
          toast.success("Servicio actualizado");
        } else {
          await crearServicio(data);
          toast.success("Servicio creado");
        }
        router.refresh();
        onSuccess?.();
      } catch (error) {
        toast.error("Ocurrió un error al guardar el servicio");
        console.error(error);
      }
    });
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      {!clienteIdFijo && (
        <div className="space-y-1.5">
          <Label htmlFor="clienteId">Cliente *</Label>
          <Controller
            name="clienteId"
            control={control}
            render={({ field }) => (
              <Select
                value={field.value}
                onValueChange={field.onChange}
                disabled={esEdicion}
              >
                <SelectTrigger id="clienteId">
                  <SelectValue placeholder="Seleccionar cliente">
                    {(value: string) => {
                      const c = clientes.find((c) => c.id === value);
                      return c ? (
                        <span className="flex items-center gap-2">
                          <ClienteColorDot color={c.color} nombre={c.nombre} />
                          {c.nombre}
                        </span>
                      ) : (
                        "Seleccionar cliente"
                      );
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {clientes.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      <span className="flex items-center gap-2">
                        <ClienteColorDot color={c.color} nombre={c.nombre} />
                        {c.nombre}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
          {errors.clienteId && (
            <p className="text-sm text-red-600">{errors.clienteId.message}</p>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="tipo">Tipo de servicio *</Label>
          <Controller
            name="tipo"
            control={control}
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="tipo">
                  {/* Render-prop: sin esto, el valor "cerrado" muestra el
                      código crudo del enum (ej. "DESARROLLO_WEB") en vez de
                      la etiqueta — mismo bug ya encontrado y arreglado en
                      Modalidad de pago (clients/components/client-form.tsx). */}
                  <SelectValue>{(value: string) => TIPO_SERVICIO_LABELS[value] ?? value}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {TIPOS_SERVICIO.map((tipo) => (
                    <SelectItem key={tipo} value={tipo}>
                      {TIPO_SERVICIO_LABELS[tipo]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="frecuencia">Frecuencia *</Label>
          <Controller
            name="frecuencia"
            control={control}
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="frecuencia">
                  <SelectValue>{(value: string) => FRECUENCIA_LABELS[value] ?? value}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {FRECUENCIAS_SERVICIO.map((frecuencia) => (
                    <SelectItem key={frecuencia} value={frecuencia}>
                      {FRECUENCIA_LABELS[frecuencia]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
        </div>
      </div>

      {/* Día de ingreso: sólo tiene sentido si el servicio se repite. */}
      {frecuenciaSeleccionada !== "UNICO" && (
        <div className="space-y-1.5">
          <Label htmlFor="venceFinDeMes">Fecha de vencimiento *</Label>
          <Controller
            name="venceFinDeMes"
            control={control}
            render={({ field }) => (
              <Select
                value={field.value ? "FIN_DE_MES" : "MISMO_DIA"}
                onValueChange={(value) => field.onChange(value === "FIN_DE_MES")}
              >
                <SelectTrigger id="venceFinDeMes" className="w-full">
                  <SelectValue>{(value: string) => DIA_DE_COBRO_LABELS[value] ?? value}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(DIA_DE_COBRO_LABELS).map(([valor, label]) => (
                    <SelectItem key={valor} value={valor}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
        </div>
      )}

      {tipoSeleccionado === "OTRO" && (
        <div className="space-y-1.5">
          <Label htmlFor="nombrePersonalizado">Especificar *</Label>
          <Input
            id="nombrePersonalizado"
            {...register("nombrePersonalizado")}
          />
          {errors.nombrePersonalizado && (
            <p className="text-sm text-red-600">
              {errors.nombrePersonalizado.message}
            </p>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="precio">Precio *</Label>
          <div className="flex gap-2">
            <Input
              id="precio"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              className="flex-1"
              {...register("precio")}
            />
            <Controller
              name="moneda"
              control={control}
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id="moneda" className="w-24">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MONEDAS.map((moneda) => (
                      <SelectItem key={moneda} value={moneda}>
                        {moneda}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </div>
          <ImporteInterpretadoCampo control={control} name="precio" monedaCampo="moneda" />
          {errors.precio && (
            <p className="text-sm text-red-600">{errors.precio.message}</p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="fechaInicio">Fecha de inicio *</Label>
          <Controller
            name="fechaInicio"
            control={control}
            render={({ field }) => (
              <DatePicker id="fechaInicio" value={field.value as Date | undefined} onChange={field.onChange} />
            )}
          />
          {errors.fechaInicio && (
            <p className="text-sm text-red-600">{errors.fechaInicio.message}</p>
          )}
        </div>
      </div>

      {esEdicion && (
        <div className="space-y-1.5">
          <Label htmlFor="estado">Estado</Label>
          <Controller
            name="estado"
            control={control}
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="estado">
                  <SelectValue placeholder="Seleccionar estado">
                    {(value: string) => ESTADO_STYLES[value]?.label ?? value}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {ESTADOS_SERVICIO.map((estado) => (
                    <SelectItem key={estado} value={estado}>
                      {ESTADO_STYLES[estado]?.label ?? estado}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
        </div>
      )}

      <Button type="submit" disabled={isPending} className="w-full">
        {isPending
          ? "Guardando..."
          : esEdicion
            ? "Guardar cambios"
            : "Crear servicio"}
      </Button>
    </form>
  );
}
