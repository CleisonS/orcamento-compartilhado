# Em Comum

Site de orçamento conjunto em português, pensado para o iPhone. Os dois participantes têm logins individuais e veem as mesmas movimentações. O saldo acompanha uma conta principal. Salários e aportes entram pelo valor efetivamente recebido.

## Funcionalidades

| Área | O que o app oferece |
| --- | --- |
| Visão do mês | Entradas por origem, saídas pagas, saldo registrado, saldo após compromissos e gastos por categoria |
| Histórico | Lançamentos de Pix, débito, crédito e outras formas de pagamento, com filtros e exportação em CSV |
| Patrimônio | Saldos mensais de reservas, investimentos, bens e dívidas, evolução do patrimônio líquido e conferência com extratos |
| Investimentos | Compras, vendas, preço médio, cotações, posições e proventos por mês para ações, FIIs, BDRs e ETFs |
| Contas | Vencimentos, registro de pagamento e cópia de contas recorrentes do mês anterior |
| Cartões | Compras parceladas, faturas por mês, pagamentos parciais ou totais e limite disponível estimado |
| Importação Cresol | Leitura de PDF, conferência com o subtotal, seleção de compras e alerta de duplicatas |
| Acesso | Um administrador e um participante, ativação por convite, autenticação em dois fatores e histórico de alterações |
| Interface | Layout responsivo, temas claro e escuro e ícone para a Tela de Início do iPhone |

O orçamento registra compras no crédito pelo cartão e o pagamento da fatura pela conta principal. Isso permite acompanhar os compromissos futuros sem duplicar a saída de dinheiro. O limite estimado usa o saldo em aberto de todas as faturas registradas, incluindo parcelas futuras lançadas no app, e é atualizado conforme os pagamentos são registrados.

## Estrutura do projeto

| Arquivo ou pasta | Responsabilidade |
| --- | --- |
| `public/` | Interface em HTML, CSS e JavaScript, sem framework |
| `server.mjs` | Servidor HTTP Node.js, API, autenticação, persistência em SQLite e backups |
| `finance.mjs` | Regras de saldo, parcelamento, faturas e relatórios mensais, com valores em centavos |
| `cresol_pdf.py` | Extração de lançamentos do PDF digital da Cresol com `pypdf` |
| `iniciar-windows.ps1` | Inicialização da instalação Windows com Tailscale Serve |
| `test/` | Testes automatizados das regras financeiras e do controle de acesso |

## Em aberto

A sincronização bancária por API ainda não foi implementada. Uma integração futura com Inter, Sicoob ou Mercado Pago depende de confirmar a cobertura de transações de cartão no provedor e autorizar o acesso. Para a Cresol, o recurso disponível é a importação de um PDF por fatura. Extratos de débito são registrados separadamente.

## Experimentar no computador

Use Node.js 24 e execute na pasta do projeto.

```powershell
npm ci
npm run demo
```

Abra [a demonstração local](http://127.0.0.1:3100). Os dados são fictícios, ficam em memória e voltam ao estado inicial ao reiniciar o servidor. O modo demonstração funciona somente no computador que o executa. Ele permite testar lançamentos, faturas, contas e exportação sem criar uma conta.

## Configurar o orçamento real

### Opção Windows com Tailscale Serve

`iniciar-windows.ps1` inicia o servidor real na porta interna 3101, usando a origem HTTPS da máquina no Tailscale. O banco fica em `%LOCALAPPDATA%\Em Comum\Orcamento`. Use `-PrepararAcesso` uma vez para gerar o primeiro convite para o e-mail do usuário do Tailscale. O código fica em `Primeiro acesso.txt` nesse diretório e o arquivo é removido após a ativação.

O proxy privado é configurado com `tailscale serve --bg http://127.0.0.1:3101`. Se solicitado, o proprietário da rede autoriza HTTPS no Tailscale. Para acessar pelo Safari, conecte o Tailscale nos iPhones e compartilhe a máquina com a conta Tailscale específica do segundo participante. Na tela do site, cada pessoa ativa também sua própria conta do Em Comum. O Windows precisa ficar ligado e o processo deve estar em execução. Um atalho na inicialização pode iniciar o servidor após entrar no Windows.

### Opção servidor separado

Em um servidor sob seu controle, execute o processo com um usuário dedicado, Node.js 24 e um volume persistente criptografado. Configure estas variáveis no serviço.

| Variável | Valor de exemplo | Finalidade |
| --- | --- | --- |
| `APP_ORIGIN` | `https://orcamento.seudominio.com.br` | Origem HTTPS usada no Safari, sem barra final |
| `DATA_DIR` | `/var/lib/em-comum` | Diretório privado e persistente do SQLite |
| `PORT` | `3100` | Porta interna |

Configure o DNS e um proxy HTTPS no mesmo servidor, encaminhando para `127.0.0.1:3100`. Exponha somente o proxy. Exemplo de configuração para Caddy com um domínio apontado para o servidor.

```caddyfile
orcamento.seudominio.com.br {
    reverse_proxy 127.0.0.1:3100
}
```

Com as mesmas variáveis e usuário do serviço, gere o convite inicial e inicie o app.

```text
npm ci
node server.mjs invite-admin seu-email@example.com SeuNome
npm start
```

1. No endereço HTTPS, selecione **Tenho um convite** e informe o código mostrado no terminal. O convite é de uso único e vence em 24 horas.
2. Escaneie o QR code com um autenticador. A chave para configurar manualmente fica no link **Configurar sem QR code**. Escolha uma senha de pelo menos 12 caracteres e confirme o código de seis dígitos. Use um canal privado para entregar códigos de ativação.
3. Em **Ajustes**, informe o saldo no início da data escolhida. Registre os movimentos daquele dia em diante para calcular o saldo da conta. Os lançamentos anteriores continuam disponíveis no histórico.
4. Em **Ajustes → Acesso ao orçamento**, gere o convite para a segunda conta. A pessoa convidada configura senha e autenticador próprios. Os dois podem editar os lançamentos.
5. No Safari, abra o menu de compartilhamento e escolha **Adicionar à Tela de Início**, se quiser abrir o site por um ícone.

O app usa sessões com expiração de 12 horas ou de 7 dias ao marcar **Manter conectado por 7 dias neste dispositivo**. Usa cookies `HttpOnly` e `Secure` em HTTPS, verificação de origem em gravações e limite de tentativas de autenticação. Sair encerra a sessão atual, e a revogação invalida as sessões do participante. O servidor de produção deve manter o relógio sincronizado e o banco deve ficar restrito ao usuário do serviço. O arquivo contém valores financeiros e material de autenticação. Mantenha o armazenamento e as cópias criptografados.

### Recuperar acesso

- Para a segunda conta, o administrador pode revogar o acesso e emitir um novo convite para o mesmo e-mail. Os lançamentos anteriores permanecem.
- Para a conta administradora, o operador do servidor pode executar `node server.mjs reset-admin seu-email@example.com --confirm`. O comando invalida a senha, o autenticador e as sessões anteriores e emite um novo código de ativação.

### Backup e restauração

Execute `node server.mjs backup /caminho/privado/orcamento-AAAA-MM-DD.sqlite` com as mesmas variáveis do serviço. Use um destino novo. O comando cria uma cópia consistente mesmo com o app em execução. Agende a frequência desejada na hospedagem e guarde uma cópia criptografada fora do volume principal.

Para testar a restauração, copie o backup como `orcamento.sqlite` para um diretório de dados novo e execute o app localmente apontando `DATA_DIR` para esse diretório. Confira o histórico e os saldos. Evite reutilizar arquivos auxiliares `-wal` e `-shm` de outra instalação. Para produção, pare o serviço antes de trocar o diretório e valide os acessos, pois o backup inclui o estado das contas na data da cópia. O CSV é um extrato do mês com os filtros aplicados.

## Como o saldo é calculado

Em **Histórico → Patrimônio**, registre os valores do fim de cada mês ou os valores atuais se o mês estiver em andamento. O saldo da conta principal e as faturas em aberto são calculados a partir do orçamento. Cadastre outros bens, reservas e dívidas separadamente para evitar contar o mesmo saldo duas vezes. O gráfico deixa meses sem registro em branco. A conferência compara o extrato com os registros do orçamento e não modifica lançamentos nem saldos da conta principal.

Em **Investimentos**, os dois usuários autorizados podem registrar operações da carteira compartilhada. Compras usam o total pago, e vendas dão baixa pelo custo médio da posição anterior. Proventos são lançados pelo valor efetivamente recebido e aparecem no mês da entrada. Este módulo não cria lançamentos de caixa nem preenche automaticamente os saldos mensais de Patrimônio. Os dados fictícios da prévia local não são transferidos.

As cotações da brapi são consultadas pelo servidor ao abrir a aba ou usar **Atualizar cotações**, até uma consulta por ativo por dia e até 25 ativos por dia. O app preserva a data da cotação e o último preço disponível. Configure `BRAPI_TOKEN` no ambiente do servidor para consultar ativos fora dos exemplos públicos. No Windows, o iniciador também aceita um arquivo `brapi.dpapi` no diretório privado do banco, criado com `Read-Host -AsSecureString` e `ConvertFrom-SecureString` na mesma conta do Windows. A chave não é enviada ao navegador. A cotação manual é oferecida como alternativa.

- Pix e débito reduzem o saldo quando lançados. As contas reduzem o saldo na data em que foram marcadas como pagas.
- Uma compra no crédito gera parcelas. O pagamento da fatura afeta o caixa, inclusive se parcial. É possível informar a primeira fatura manualmente quando o cartão atribui a compra a um mês diferente do sugerido.
- O saldo após os compromissos desconta contas e faturas em aberto com vencimento até o mês selecionado, inclusive atrasadas. Use **Contas → Copiar recorrentes** para preparar as contas do mês seguinte.
- No gráfico por categoria, as contas aparecem no mês do vencimento e as parcelas no mês da fatura. Estornos são ligados à compra original. O excedente de crédito de uma fatura é levado à próxima.

### Importar a fatura Cresol

No servidor, instale Python 3 e `pypdf` com `python -m pip install pypdf`. Use `CRESOL_PYTHON` se precisar indicar o executável. Em **Cartões → Importar PDF Cresol**, selecione o cartão e o PDF digital (até 5 MB), revise as compras, as possíveis duplicatas e as categorias antes de confirmar. O servidor processa o PDF em memória. O arquivo não é salvo.

São importadas somente as compras e as parcelas cobradas naquela fatura. O importador não cria parcelas futuras e não registra pagamentos, juros, tarifas e estornos automaticamente. Lance eventuais diferenças e pagamentos separadamente para conciliar o total com a fatura do banco.

## Testes

Execute `npm test`. A suíte cobre fluxo de dois meses, arredondamento das parcelas, estornos, ativação por convite com MFA, acesso compartilhado, revogação, proteção contra gravação duplicada e integridade do backup.
