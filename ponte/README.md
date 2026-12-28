# Ponte do Kidiversão (Cloudflare Worker)

Permite que o Claude veja, pesquise, lance e edite os dados do app sem ter nenhuma chave do Firebase.
A ponte entra no app como o usuário **claude** e segue as mesmas regras de segurança.
Ela só acessa máquinas, produtos, compras/despesas, coletas, ajustes e cotações — nunca os acessos (usuários).

**Para cortar o acesso a qualquer momento:** no app, Ajustes → Acessos → remova o usuário `claude`.

## Instalação (uma vez)

1. **Usuário no app** — Ajustes → Acessos → usuário `claude`, papel **Administrador**, com uma senha forte.
2. **Worker** — Cloudflare → Workers e Pages → Criar → Worker (“Hello World”) → nome `kidiversao-ponte` → Implantar.
   Depois **Editar código**, apague tudo, cole o conteúdo de `worker.js` e clique em **Implantar**.
3. **Segredos** — no Worker: Configurações → Variáveis e segredos → Adicionar (tipo **Segredo**):
   - `SENHA_CLAUDE`: a senha do usuário `claude` do passo 1
   - `TOKEN_PONTE`: outra senha longa e aleatória (é a chave que o Claude usa para falar com a ponte)
4. Abra `https://kidiversao-ponte.<sua-conta>.workers.dev/saude` — deve aparecer `"ok": true`.
5. No Claude, o `TOKEN_PONTE` é salvo pelo formulário seguro de credenciais do ambiente (nunca na conversa).

## Rotas

Todas exigem `Authorization: Bearer <TOKEN_PONTE>`.

| Método | Rota | O que faz |
|---|---|---|
| GET | `/v1/<colecao>` | lista todos os documentos |
| GET | `/v1/<colecao>/<id>` | um documento |
| POST | `/v1/<colecao>` | cria (id gerado) |
| PUT | `/v1/<colecao>/<id>` | grava o documento inteiro (mantém criadoPor/criadoEm/soEstoque) |
| PATCH | `/v1/<colecao>/<id>` | altera só os campos enviados |
| DELETE | `/v1/<colecao>/<id>` | apaga e devolve o que foi apagado |

Coleções: `maquinas`, `produtos`, `compras` (compras e despesas), `vendas` (coletas), `config`, `cotacoes`.
Tudo que a ponte grava leva `origem: "claude"`.
