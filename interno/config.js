// Configuração do Supabase (Project Settings → API).
// A chave "publishable" (ou "anon public") é pública por natureza: o acesso aos dados é
// controlado pelas regras do banco (RLS). NUNCA coloque aqui a chave secret / service_role.
window.LIVRO_CAIXA_CONFIG = {
  supabaseUrl: 'https://imviumovlrkkfjeucwst.supabase.co',
  supabaseAnonKey: 'sb_publishable_dJrGGosVp7kaRWEuXlHLpA_QZ5bFMu1',
  // nome da Edge Function que cria usuários (código em supabase/functions/usuarios/index.ts)
  funcaoUsuarios: 'rapid-handler'
};
