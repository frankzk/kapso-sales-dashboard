import { beforeEach,describe,expect,it,vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SwaypCreateGuideInput } from "@/lib/swayp";
const create=vi.hoisted(()=>vi.fn());
vi.mock("@/lib/swayp",()=>({createGuide:create,swaypOptsFromEnv:()=>({})}));
import { emitSwaypOnce } from "@/lib/swayp-emission";
function setup(claim:unknown={id:"claim"},saveError:null|{message:string}=null) {
  const updates:unknown[]=[];
  const rpc=vi.fn(async()=>({data:claim,error:null}));
  const admin={rpc,from:()=>({update:(row:unknown)=>{updates.push(row);return {eq:async()=>({error:saveError})};}})} as unknown as SupabaseClient;
  const args={admin,storeId:"s",orderId:"o",sourceKey:"g",city:"arequipa",input:{productos:[]} as unknown as SwaypCreateGuideInput};
  return {args,updates,rpc};
}
beforeEach(()=>vi.clearAllMocks());
describe("POST de guía como máximo una vez",()=>{
  it("no llama a Swayp sin obtener la reserva persistente",async()=>{
    const x=setup({error:"Emisión previa"});expect((await emitSwaypOnce(x.args)).ok).toBe(false);expect(create).not.toHaveBeenCalled();
  });
  it("guarda el número emitido antes de crear la salida local",async()=>{
    const x=setup();create.mockResolvedValue({guia:50001,idEstado:1});
    expect(await emitSwaypOnce(x.args)).toEqual({ok:true,guia:"50001",idEstado:1});
    expect(x.updates).toEqual([{state:"created",guide_code:"50001",swayp_state:1}]);
  });
  it("un timeout queda en revisión y nunca se reintenta dentro de la llamada",async()=>{
    const x=setup();create.mockRejectedValue(new Error("timeout"));
    expect(await emitSwaypOnce(x.args)).toMatchObject({ok:false});expect(create).toHaveBeenCalledTimes(1);
    expect(x.updates).toEqual([{state:"review",error:"timeout"}]);
  });
  it("si falla persistir una guía emitida, devuelve su número y detiene el alta local",async()=>{
    const x=setup({id:"claim"},{message:"database offline"});create.mockResolvedValue({guia:50002,idEstado:1});
    expect(await emitSwaypOnce(x.args)).toMatchObject({ok:false,reason:expect.stringContaining("50002")});expect(create).toHaveBeenCalledTimes(1);
  });
});


// 15-12-2026, #KP213504: Swayp respondió HTTP 400 «No tienes autorización para
// usar los productos: AURE026» (no creó nada) y la emisión quedaba en revisión:
// cada intento siguiente decía «Emisión previa o incierta» (0383).
function swaypError(status:number,body:string){const e=new Error(`Swayp API HTTP ${status}: ${body}`) as Error&{status:number;body:string};e.name="SwaypError";e.status=status;e.body=body;return e;}
const AURE026='{"error":"ERROR (PROD): -> No tienes autorización para usar los productos: AURE026"}';
describe("un rechazo de Swayp (4xx) no traba el pedido",()=>{
  it("queda `rejected`, libera su clave y dice el motivo de Swayp con qué hacer",async()=>{
    const x=setup();create.mockRejectedValue(swaypError(400,AURE026));
    const res=await emitSwaypOnce(x.args);
    expect(res.ok).toBe(false);
    const reason=(res as {reason:string}).reason;
    expect(reason).toContain("Swayp la rechazó: «No tienes autorización para usar los productos: AURE026».");
    expect(reason).toContain("«Catálogo de productos»");
    expect(reason).not.toContain("ERROR (PROD)");
    expect(x.updates).toEqual([{state:"rejected",error:`Swayp API HTTP 400: ${AURE026}`,source_key:"g#rechazada-claim"}]);
    expect(create).toHaveBeenCalledTimes(1);
  });
  it("sin la 0383 (la base no acepta `rejected`) queda en revisión, como antes",async()=>{
    const x=setup({id:"claim"},{message:"violates check constraint"});create.mockRejectedValue(swaypError(400,AURE026));
    await emitSwaypOnce(x.args);
    expect(x.updates.map((u)=>(u as {state:string}).state)).toEqual(["rejected","review"]);
  });
  it("un 5xx es incierto: sigue en revisión",async()=>{
    const x=setup();create.mockRejectedValue(swaypError(500,'{"error":"Internal Server Error"}'));
    await emitSwaypOnce(x.args);
    expect(x.updates).toEqual([{state:"review",error:'Swayp API HTTP 500: {"error":"Internal Server Error"}'}]);
  });
  // 26-12-2026, #KP210314 (0390): sin ciudad no hay guía que crear, aunque lo conteste con un 500.
  it("un destino que Swayp no conoce es un rechazo: no traba el pedido y dice qué hacer",async()=>{
    const body='{"error":"ERROR (PROD): -> No se encontraron datos para la ciudad 120901!"}';
    const x=setup();create.mockRejectedValue(swaypError(500,body));
    const res=await emitSwaypOnce(x.args);
    expect(x.updates).toEqual([{state:"rejected",error:`Swayp API HTTP 500: ${body}`,source_key:"g#rechazada-claim"}]);
    const reason=(res as {reason:string}).reason;
    expect(reason).toContain("Swayp la rechazó: «No se encontraron datos para la ciudad 120901!».");
    expect(reason).toContain("pídele que lo active");
    expect(reason).toContain("«Guía Swayp directa»");
    const sql=require("node:fs").readFileSync("db/migrations/0390_swayp_unknown_city.sql","utf8") as string;
    expect(sql).toContain("and error ~* '^Swayp API HTTP 500:.*no se encontraron datos para la ciudad [0-9]+'");
    expect(sql).toMatch(/where state = 'review'\s+and child_id is null\s+and guide_code is null/);
  });
  it("si la reserva choca con un intento sin confirmar, dice cuál y qué respondió Swayp",async()=>{
    const rows=[{id:"e1",state:"review",error:"Swayp API HTTP 500: timeout",created_at:"2026-12-15T17:16:31Z",child_id:null,guide_code:null}];
    const q:Record<string,unknown>={};for(const m of ["select","eq","neq","order"]) q[m]=()=>q;q.limit=async()=>({data:rows,error:null});
    const admin={rpc:vi.fn(async()=>({data:{error:"Emisión previa o incierta: revisar antes de emitir otra guía"},error:null})),from:()=>q} as unknown as SupabaseClient;
    const res=await emitSwaypOnce({admin,storeId:"s",orderId:"o",sourceKey:"g",city:"arequipa",input:{productos:[]} as unknown as SwaypCreateGuideInput});
    expect(res).toMatchObject({ok:false});
    const reason=(res as {reason:string}).reason;
    expect(reason).toContain("Hay un intento anterior sin confirmar (15/12 12:16)");
    expect(reason).toContain("Swayp respondió: «Swayp API HTTP 500: timeout»");
    expect(create).not.toHaveBeenCalled();
  });
});

describe("0383: la reserva ignora lo rechazado",()=>{
  const sql=require("node:fs").readFileSync("db/migrations/0383_swayp_emission_rejected.sql","utf8") as string;
  it("el estado existe, no frena ni reserva stock, y solo se libera lo que fue 4xx",()=>{
    expect(sql).toContain("check (state in ('sending','created','review','rejected'))");
    expect(sql).toContain("or (order_id=p_order and state<>'rejected' and (state<>'created' or child_id is null))) then");
    expect(sql).toContain("and e.state<>'rejected'");
    expect(sql).toContain("error ~ '^Swayp API HTTP 4[0-9][0-9]:'");
    expect(sql).toContain("and child_id is null");
    expect(sql).toContain("and guide_code is null");
  });
});
