-- ============================================================
-- Migration 037 — Tabela de referência do scanner (alimentos preparados)
-- Valores por 100 g de parte comestível + uma medida caseira por alimento.
-- O scanner estima gramas e calcula as calorias a partir destas linhas.
--
-- Fontes:
--   Nutrientes: NÚCLEO DE ESTUDOS E PESQUISAS EM ALIMENTAÇÃO (NEPA/UNICAMP).
--     Tabela Brasileira de Composição de Alimentos – TACO. 4. ed. revisada e
--     ampliada. Campinas: NEPA/UNICAMP, 2011. (Tabela 1)
--     external_id = número do alimento na TACO. "Tr" (traço) = 0.
--     Fibra "NA" (não aplicável, nota ††† da TACO) em alimentos de origem
--     animal = 0; cada linha assim leva o aviso no comentário.
--   Medidas caseiras: INSTITUTO BRASILEIRO DE GEOGRAFIA E ESTATÍSTICA (IBGE).
--     Pesquisa de Orçamentos Familiares 2008-2009: Tabela de Medidas Referidas
--     para os Alimentos Consumidos no Brasil. Rio de Janeiro: IBGE, 2011.
--     ISBN 978-85-240-4196-9.
--     O comentário de cada linha cita código e descrição do alimento no IBGE,
--     preparação, medida, gramas e a fonte/descrição de referência da tabela.
--     serving_label/serving_size_g ficam NULL quando a medida é ambígua.
--
-- Aplicação manual no SQL Editor do Supabase. Idempotente: pode rodar de novo,
-- com ou sem a 009 aplicada. Linhas da 009 que são o mesmo alimento reaproveitam
-- o nome dela, e o ON CONFLICT (name) atualiza a linha em vez de duplicar.
-- ============================================================

ALTER TABLE public.foods ADD COLUMN IF NOT EXISTS scanner_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS foods_scanner_key_unique ON public.foods (scanner_key);

-- Mesmo índice da 009, necessário para o ON CONFLICT (name).
CREATE UNIQUE INDEX IF NOT EXISTS foods_name_unique ON public.foods (name);

INSERT INTO public.foods (scanner_key, name, category, source, external_id, calories, protein_g, carbs_g, fat_g, fiber_g, serving_size_g, serving_unit, serving_label) VALUES
  -- Cereais e massas
  ('arroz_branco_cozido', 'Arroz branco cozido', 'Cereais', 'TACO', '3', 128, 2.5, 28.1, 0.2, 1.6, 45, 'g', 'colher de servir'), -- TACO 3 Arroz, tipo 1, cozido | IBGE 6300101 Arroz (polido, parboilizado); 99 Não se aplica; 12 Colher de arroz/servir = 45 g (fonte 1 Arroz cozido - colher de arroz cheia)
  ('arroz_integral_cozido', 'Arroz integral cozido', 'Cereais', 'TACO', '1', 124, 2.6, 25.8, 1.0, 2.7, 63, 'g', 'colher de servir'), -- TACO 1 Arroz, integral, cozido | IBGE 6300201 Arroz integral; 99 Não se aplica; 12 Colher de arroz/servir = 63 g (fonte 1 Arroz integral cozido - colher de arroz cheia)
  ('cuscuz_milho', 'Cuscuz, de milho, cozido com sal', 'Cereais', 'TACO', '533', 113, 2.2, 25.3, 0.7, 2.1, 135, 'g', 'pedaço médio'), -- TACO 533 Cuscuz, de milho, cozido com sal | IBGE 6902901 Cuscuz; 99 Não se aplica; 32 Fatia = 135 g (fonte 1 Cuscuz de milho - pedaço médio)
  ('farofa', 'Mandioca, farofa, temperada', 'Cereais', 'TACO', '131', 406, 2.1, 80.3, 9.1, 7.8, 15, 'g', 'colher de sopa'), -- TACO 131 Mandioca, farofa, temperada | IBGE 8502201 Farofa; 99 Não se aplica; 16 Colher de sopa = 15 g (fonte 1 Farofa - colher de sopa cheia)
  ('tapioca', 'Tapioca, com manteiga', 'Cereais', 'TACO', '551', 348, 0.1, 63.6, 10.9, 0.0, NULL, 'g', NULL), -- TACO 551 Tapioca, com manteiga | sem medida caseira: IBGE 6501516 só traz tapioca com coco (unidade 50 g), recheio diferente da TACO
  ('pao_frances', 'Pão francês', 'Panificados', 'TACO', '53', 300, 8.0, 58.6, 3.1, 2.3, 50, 'g', 'unidade'), -- TACO 53 Pão, trigo, francês | IBGE 8000105 Pão de sal; 99 Não se aplica; 103 Unidade = 50 g (fonte 1 Pão francês - unidade)
  ('pao_de_queijo', 'Pão, de queijo, assado', 'Panificados', 'TACO', '140', 363, 5.1, 34.2, 24.6, 0.6, 20, 'g', 'unidade média'), -- TACO 140 Pão, de queijo, assado | IBGE 8000801 Pão de queijo; 99 Não se aplica; 103 Unidade = 20 g (fonte 1 Pão de queijo - unidade média)
  -- Leguminosas
  ('feijao_carioca_cozido', 'Feijão carioca cozido', 'Leguminosas', 'TACO', '561', 76, 4.8, 13.6, 0.5, 8.5, 140, 'g', 'concha'), -- TACO 561 Feijão, carioca, cozido | IBGE 6303102 Feijão (preto, mulatinho, roxo, rosinha, etc.); 99 Não se aplica; 17 Concha = 140 g (fonte 1 Feijão branco cozido - concha média cheia)
  ('feijao_preto_cozido', 'Feijão preto cozido', 'Leguminosas', 'TACO', '567', 77, 4.5, 14.0, 0.5, 8.4, 140, 'g', 'concha'), -- TACO 567 Feijão, preto, cozido | IBGE 6303102 Feijão (preto, mulatinho, roxo, rosinha, etc.); 99 Não se aplica; 17 Concha = 140 g (fonte 1 Feijão branco cozido - concha média cheia)
  ('lentilha_cozida', 'Lentilha cozida', 'Leguminosas', 'TACO', '577', 93, 6.3, 16.3, 0.5, 7.9, 160, 'g', 'concha'), -- TACO 577 Lentilha, cozida | IBGE 6302901 Lentilha; 99 Não se aplica; 17 Concha = 160 g (fonte 1 Lentilha cozida - concha média cheia)
  -- Carnes e ovos
  ('frango_peito_grelhado', 'Peito de frango grelhado', 'Carnes', 'TACO', '410', 159, 32.0, 0.0, 2.5, 0.0, 100, 'g', 'filé médio'), -- TACO 410 Frango, peito, sem pele, grelhado | fibra NA (não aplicável, TACO) = 0; IBGE 7800402 Filé de frango; 3 Grelhado(a)/brasa/churrasco; 5 Bife = 100 g (fonte 1 Frango frito - filé médio)
  ('frango_coxa_assada', 'Frango, coxa, com pele, assada', 'Carnes', 'TACO', '396', 215, 28.5, 0.1, 10.4, 0.0, 55, 'g', 'coxa grande'), -- TACO 396 Frango, coxa, com pele, assada | fibra NA (não aplicável, TACO) = 0; IBGE 7800302 Frango em pedaços; 4 Assado(a); 25 Coxa = 55 g (fonte 1 Frango assado - coxa grande)
  ('frango_empanado_frito', 'Frango, filé, à milanesa', 'Carnes', 'TACO', '401', 221, 28.5, 7.5, 7.8, 1.1, 140, 'g', 'filé médio'), -- TACO 401 Frango, filé, à milanesa | IBGE 7800402 Filé de frango; 6 Empanado(a)/à milanesa; 5 Bife = 140 g (fonte 1 Frango à milanesa - filé médio)
  ('patinho_grelhado', 'Carne, bovina, patinho, sem gordura, grelhado', 'Carnes', 'TACO', '377', 219, 35.9, 0.0, 7.3, 0.0, 100, 'g', 'bife médio'), -- TACO 377 Carne, bovina, patinho, sem gordura, grelhado | fibra NA (não aplicável, TACO) = 0; IBGE 7100501 Patinho; 3 Grelhado(a)/brasa/churrasco; 5 Bife = 100 g (fonte 1 Bife bovino - unidade média)
  ('contra_file_grelhado', 'Carne, bovina, contra-filé, sem gordura, grelhado', 'Carnes', 'TACO', '346', 194, 35.9, 0.0, 4.5, 0.0, 100, 'g', 'bife médio'), -- TACO 346 Carne, bovina, contra-filé, sem gordura, grelhado | fibra NA (não aplicável, TACO) = 0; IBGE 7100201 Contrafilé; 3 Grelhado(a)/brasa/churrasco; 5 Bife = 100 g (fonte 1 Bife bovino - unidade média)
  ('alcatra_grelhada', 'Carne, bovina, miolo de alcatra, sem gordura, grelhado', 'Carnes', 'TACO', '370', 241, 31.9, 0.0, 11.6, 0.0, 100, 'g', 'bife médio'), -- TACO 370 Carne, bovina, miolo de alcatra, sem gordura, grelhado | fibra NA (não aplicável, TACO) = 0; IBGE 7100301 Alcatra; 3 Grelhado(a)/brasa/churrasco; 5 Bife = 100 g (fonte 1 Bife bovino - unidade média)
  ('carne_moida_cozida', 'Carne moída cozida', 'Carnes', 'TACO', '326', 212, 26.7, 0.0, 10.9, 0.0, 60, 'g', 'colher de servir'), -- TACO 326 Carne, bovina, acém, moído, cozido | fibra NA (não aplicável, TACO) = 0; IBGE 7104301 Carne moída; 7 Refogado(a); 12 Colher de arroz/servir = 60 g (fonte 1 Carne bovina moída - colher de arroz cheia)
  ('linguica_grelhada', 'Lingüiça, porco, grelhada', 'Carnes', 'TACO', '423', 296, 23.2, 0.0, 21.9, 0.0, 60, 'g', 'gomo'), -- TACO 423 Lingüiça, porco, grelhada | fibra NA (não aplicável, TACO) = 0; IBGE 8102204 Linguiça (suína, bovina, mista, etc.); 3 Grelhado(a)/brasa/churrasco; 67 Gomo = 60 g (fonte 1 Linguiça - gomo)
  ('lombo_porco_assado', 'Porco, lombo, assado', 'Carnes', 'TACO', '432', 210, 35.7, 0.0, 6.4, 0.0, 95, 'g', 'pedaço'), -- TACO 432 Porco, lombo, assado | fibra NA (não aplicável, TACO) = 0; IBGE 7103701 Lombo suíno; 4 Assado(a); 81 Pedaço = 95 g (fonte 2 Porco lombo assado - 1/2 fatia)
  ('bisteca_porco_frita', 'Porco, bisteca, frita', 'Carnes', 'TACO', '428', 311, 33.7, 0.0, 18.5, 0.0, 70, 'g', 'pedaço pequeno'), -- TACO 428 Porco, bisteca, frita | fibra NA (não aplicável, TACO) = 0; IBGE 7103305 Bisteca suína; 5 Frito(a); 81 Pedaço = 70 g (fonte 8 Bisteca de porco assada - pedaço pequeno)
  ('salmao_grelhado', 'Salmão grelhado', 'Pescados', 'TACO', '315', 229, 23.9, 0.0, 14.0, 0.0, 120, 'g', 'filé médio'), -- TACO 315 Salmão, filé, com pele, fresco, grelhado | fibra NA (não aplicável, TACO) = 0; IBGE 7200101 Peixe de mar (inteiro, em posta, em filé, etc.); 3 Grelhado(a)/brasa/churrasco; 33 Filé = 120 g (fonte 1 Peixe cozido - filé médio)
  ('sardinha_frita', 'Sardinha, frita', 'Pescados', 'TACO', '320', 257, 33.4, 0.0, 12.7, 0.0, NULL, 'g', NULL), -- TACO 320 Sardinha, frita | fibra NA (não aplicável, TACO) = 0; sem medida caseira: IBGE 7703002 só traz sardinha em conserva, não frita
  ('ovo_cozido', 'Ovo de galinha cozido', 'Ovos', 'TACO', '488', 146, 13.3, 0.6, 9.5, 0.0, 45, 'g', 'unidade média'), -- TACO 488 Ovo, de galinha, inteiro, cozido/10minutos | fibra NA (não aplicável, TACO) = 0; IBGE 7803301 Ovo de galinha; 2 Cozido(a); 103 Unidade = 45 g (fonte 1 Ovo de galinha cozido - unidade média)
  ('ovo_frito', 'Ovo, de galinha, inteiro, frito', 'Ovos', 'TACO', '490', 240, 15.6, 1.2, 18.6, 0.0, 50, 'g', 'unidade média'), -- TACO 490 Ovo, de galinha, inteiro, frito | fibra NA (não aplicável, TACO) = 0; IBGE 7803301 Ovo de galinha; 5 Frito(a); 103 Unidade = 50 g (fonte 1 Ovo de galinha frito - unidade média)
  -- Tubérculos
  ('batata_cozida', 'Batata cozida', 'Tubérculos', 'TACO', '91', 52, 1.2, 11.9, 0.0, 1.3, 140, 'g', 'unidade média'), -- TACO 91 Batata, inglesa, cozida | IBGE 6400101 Batata-inglesa; 2 Cozido(a); 103 Unidade = 140 g (fonte 1 Batata-inglesa cozida - unidade média)
  ('batata_frita', 'Batata, inglesa, frita', 'Tubérculos', 'TACO', '93', 267, 5.0, 35.6, 13.1, 8.1, 110, 'g', 'porção'), -- TACO 93 Batata, inglesa, frita | IBGE 6400101 Batata-inglesa; 5 Frito(a); 87 Porção = 110 g (fonte 2 Batata frita (palito) - porção Guia Alimentar)
  ('batata_doce_cozida', 'Batata-doce cozida', 'Tubérculos', 'TACO', '88', 77, 0.6, 18.4, 0.1, 2.2, 70, 'g', 'fatia média'), -- TACO 88 Batata, doce, cozida | IBGE 6400401 Batata-doce; 2 Cozido(a); 81 Pedaço = 70 g (fonte 1 Batata-doce cozida - fatia média)
  ('mandioca_cozida', 'Mandioca cozida', 'Tubérculos', 'TACO', '129', 125, 0.6, 30.1, 0.3, 1.6, 100, 'g', 'pedaço médio'), -- TACO 129 Mandioca, cozida | IBGE 6400601 Mandioca; 2 Cozido(a); 81 Pedaço = 100 g (fonte 1 Aipim cozido - pedaço médio)
  ('mandioca_frita', 'Mandioca, frita', 'Tubérculos', 'TACO', '132', 300, 1.4, 50.3, 11.2, 1.9, 80, 'g', 'pedaço médio'), -- TACO 132 Mandioca, frita | IBGE 6400601 Mandioca; 5 Frito(a); 81 Pedaço = 80 g (fonte 1 Aipim frito - pedaço médio)
  -- Hortaliças
  ('alface', 'Alface crespa', 'Hortaliças', 'TACO', '78', 11, 1.3, 1.7, 0.2, 1.8, 10, 'g', 'folha média'), -- TACO 78 Alface, crespa, crua | IBGE 6700101 Alface; 99 Não se aplica; 34 Folha = 10 g (fonte 1 Alface - folha média)
  ('tomate', 'Tomate', 'Hortaliças', 'TACO', '157', 15, 1.1, 3.1, 0.2, 1.2, 15, 'g', 'fatia média'), -- TACO 157 Tomate, com semente, cru | IBGE 6705101 Tomate; 99 Não se aplica; 96 Rodela = 15 g (fonte 1 Tomate - fatia média)
  ('cenoura_crua', 'Cenoura crua', 'Hortaliças', 'TACO', '110', 34, 1.3, 7.7, 0.2, 3.2, 12, 'g', 'colher de sopa'), -- TACO 110 Cenoura, crua | IBGE 6401201 Cenoura; 1 Cru(a); 16 Colher de sopa = 12 g (fonte 1 Cenoura crua - colher de sopa cheia ralada)
  ('cenoura_cozida', 'Cenoura, cozida', 'Hortaliças', 'TACO', '109', 30, 0.8, 6.7, 0.2, 2.6, 25, 'g', 'colher de sopa'), -- TACO 109 Cenoura, cozida | IBGE 6401201 Cenoura; 2 Cozido(a); 16 Colher de sopa = 25 g (fonte 1 Cenoura cozida - colher sopa cheia picada)
  ('brocolis_cozido', 'Brócolis cozido', 'Hortaliças', 'TACO', '100', 25, 2.1, 4.4, 0.5, 3.4, 10, 'g', 'colher de sopa'), -- TACO 100 Brócolis, cozido | IBGE 6701704 Brócolis; 2 Cozido(a); 16 Colher de sopa = 10 g (fonte 1 Brócolis cozido - colher de sopa cheia picada)
  ('abobrinha_refogada', 'Abobrinha, italiana, refogada', 'Hortaliças', 'TACO', '72', 24, 1.1, 4.2, 0.8, 1.4, 30, 'g', 'colher de sopa'), -- TACO 72 Abobrinha, italiana, refogada | IBGE 6703701 Abobrinha; 7 Refogado(a); 16 Colher de sopa = 30 g (fonte 1 Abobrinha cozida - colher de sopa cheia)
  ('couve_refogada', 'Couve, manteiga, refogada', 'Hortaliças', 'TACO', '116', 90, 1.7, 8.7, 6.6, 5.7, 20, 'g', 'colher de sopa'), -- TACO 116 Couve, manteiga, refogada | IBGE 6700501 Couve; 7 Refogado(a); 16 Colher de sopa = 20 g (fonte 1 Couve refogada - colher de sopa cheia picada)
  ('beterraba_cozida', 'Beterraba, cozida', 'Hortaliças', 'TACO', '97', 32, 1.3, 7.2, 0.1, 1.9, 12, 'g', 'fatia média'), -- TACO 97 Beterraba, cozida | IBGE 6401101 Beterraba; 2 Cozido(a); 96 Rodela = 12 g (fonte 1 Beterraba cozida - fatia média)
  -- Lácteos e frios
  ('mucarela', 'Queijo mussarela', 'Laticínios', 'TACO', '463', 330, 22.6, 3.0, 25.2, 0.0, 20, 'g', 'fatia média'), -- TACO 463 Queijo, mozarela | fibra NA (não aplicável, TACO) = 0; IBGE 7901801 Queijo muçarela; 99 Não se aplica; 32 Fatia = 20 g (fonte 1 Queijo muçarela - fatia média)
  ('queijo_minas_frescal', 'Queijo, minas, frescal', 'Laticínios', 'TACO', '461', 264, 17.4, 3.2, 20.2, 0.0, 30, 'g', 'fatia média'), -- TACO 461 Queijo, minas, frescal | fibra NA (não aplicável, TACO) = 0; IBGE 7907301 Queijo de minas frescal orgânico; 99 Não se aplica; 32 Fatia = 30 g (fonte 1 Queijo minas frescal - fatia média)
  ('iogurte_natural', 'Iogurte natural integral', 'Laticínios', 'TACO', '448', 51, 4.1, 1.9, 3.0, 0.0, 200, 'g', 'pote'), -- TACO 448 Iogurte, natural | fibra NA (não aplicável, TACO) = 0; IBGE 7901204 Iogurte natural; 99 Não se aplica; 90 Pote = 200 g (fonte 1 Iogurte desnatado - unidade)
  ('presunto', 'Presunto, sem capa de gordura', 'Frios', 'TACO', '439', 94, 14.3, 2.1, 2.7, 0.0, 15, 'g', 'fatia média'), -- TACO 439 Presunto, sem capa de gordura | fibra NA (não aplicável, TACO) = 0; IBGE 8102901 Presunto; 99 Não se aplica; 32 Fatia = 15 g (fonte 1 Presunto Sadia - fatia média)
  -- Frutas
  ('banana_prata', 'Banana prata', 'Frutas', 'TACO', '182', 98, 1.3, 26.0, 0.1, 2.0, 26, 'g', 'fatia'), -- TACO 182 Banana, prata, crua | IBGE 6801101 Banana (ouro, prata, d´água, da terra, etc.); 1 Cru(a); 32 Fatia = 26 g (fonte 14 Banana - fatia); unidade (75 g, fonte 3) não usada: o IBGE não diz se inclui a casca
  ('maca', 'Maçã Fuji', 'Frutas', 'TACO', '222', 56, 0.3, 15.2, 0.0, 1.3, 150, 'g', 'unidade média'), -- TACO 222 Maçã, Fuji, com casca, crua | IBGE 6803001 Maçã; 99 Não se aplica; 103 Unidade = 150 g (fonte 1 Maçã - unidade média)
  ('mamao_papaia', 'Mamão, Papaia, cru', 'Frutas', 'TACO', '226', 40, 0.5, 10.4, 0.1, 1.0, NULL, 'g', NULL), -- TACO 226 Mamão, Papaia, cru | sem medida só da polpa: IBGE 6803108 Papaia traz unidade 310 g (fonte 1), metade 155 g e pedaço pequeno 120 g (fonte 7), sem dizer se incluem casca e sementes
  ('laranja', 'Laranja pera', 'Frutas', 'TACO', '214', 37, 1.0, 8.9, 0.1, 0.8, 18, 'g', 'gomo'), -- TACO 214 Laranja, pêra, crua | IBGE 6801801 Laranja (pera, seleta, lima, da terra, etc.); 99 Não se aplica; 67 Gomo = 18 g (fonte 2 Laranja-Bahia/seleta - gomo); unidade média (180 g, fonte 1) não usada: inclui casca e bagaço
  ('manga', 'Manga, Tommy Atkins, crua', 'Frutas', 'TACO', '231', 51, 0.9, 12.8, 0.2, 2.1, NULL, 'g', NULL), -- TACO 231 Manga, Tommy Atkins, crua | sem medida só da polpa: IBGE 6803201 traz unidade e metade (espada, com casca e caroço) e fatia só de manga Hadden (22 g), outra variedade
  ('melancia', 'Melancia, crua', 'Frutas', 'TACO', '235', 33, 0.9, 8.1, 0.0, 0.1, NULL, 'g', NULL), -- TACO 235 Melancia, crua | sem medida só da polpa: IBGE 6803401 Melancia traz fatia média 200 g (fonte 1) e pedaço médio 150 g (fonte 7), sem dizer se incluem a casca
  ('abacate', 'Abacate', 'Frutas', 'TACO', '163', 96, 1.2, 6.0, 8.4, 6.3, 45, 'g', 'colher de sopa'), -- TACO 163 Abacate, cru | IBGE 6802701 Abacate; 99 Não se aplica; 16 Colher de sopa = 45 g (fonte 1 Abacate - colher de sopa cheia picado, só polpa); unidade média (430 g) não usada: inclui casca e caroço
  -- Salgados
  ('coxinha_frita', 'Coxinha de frango, frita', 'Salgados', 'TACO', '386', 283, 9.6, 34.5, 11.8, 5.0, 50, 'g', 'unidade média'), -- TACO 386 Coxinha de frango, frita | IBGE 8500205 Coxinha; 99 Não se aplica; 103 Unidade = 50 g (fonte 1 Coxinha de galinha - unidade média)
  ('pastel_carne_frito', 'Pastel, de carne, frito', 'Salgados', 'TACO', '56', 388, 10.1, 43.8, 20.1, 1.0, 32, 'g', 'unidade média') -- TACO 56 Pastel, de carne, frito | IBGE 8500202 Pastel (queijo, carne, palmito, etc.); 99 Não se aplica; 103 Unidade = 32 g (fonte 1 Pastel de carne - unidade média)
ON CONFLICT (name) DO UPDATE SET
  scanner_key    = EXCLUDED.scanner_key,
  category       = EXCLUDED.category,
  source         = EXCLUDED.source,
  external_id    = EXCLUDED.external_id,
  calories       = EXCLUDED.calories,
  protein_g      = EXCLUDED.protein_g,
  carbs_g        = EXCLUDED.carbs_g,
  fat_g          = EXCLUDED.fat_g,
  fiber_g        = EXCLUDED.fiber_g,
  serving_size_g = EXCLUDED.serving_size_g,
  serving_unit   = EXCLUDED.serving_unit,
  serving_label  = EXCLUDED.serving_label;
