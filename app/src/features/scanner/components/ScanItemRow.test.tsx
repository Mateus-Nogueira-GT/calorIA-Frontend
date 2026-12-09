import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { ScanItemRow } from './ScanItemRow';

const item = {
  id: '1',
  name: 'Arroz',
  calories: 200,
  protein: 4,
  carbs: 44,
  fat: 1,
  confidence: 0.9,
};

/** Renderiza e toca em "Editar" — os campos só existem no modo de edição. */
function renderEditing(props: Partial<React.ComponentProps<typeof ScanItemRow>> = {}) {
  const utils = render(
    <ScanItemRow item={item} onChange={() => {}} onRemove={() => {}} {...props} />,
  );
  fireEvent.press(utils.getByText('Editar'));
  return utils;
}

describe('ScanItemRow', () => {
  it('começa em modo leitura, com os valores por extenso e o botão Editar', () => {
    const { getByText, queryByTestId } = render(
      <ScanItemRow item={{ ...item, fiber: 3 }} onChange={() => {}} onRemove={() => {}} />,
    );
    expect(getByText('Arroz')).toBeTruthy();
    expect(getByText('200 kcal')).toBeTruthy();
    expect(getByText('Proteína 4 g · Carboidratos 44 g · Gordura 1 g · Fibra 3 g')).toBeTruthy();
    expect(getByText('Editar')).toBeTruthy();
    expect(queryByTestId('scan-item-name')).toBeNull();
  });

  it('sem fibra, a linha de leitura omite a fibra', () => {
    const { getByText } = render(
      <ScanItemRow item={{ ...item, fiber: null }} onChange={() => {}} onRemove={() => {}} />,
    );
    expect(getByText('Proteína 4 g · Carboidratos 44 g · Gordura 1 g')).toBeTruthy();
  });

  it('edita o nome via onChange', () => {
    const onChange = jest.fn();
    const { getByTestId } = renderEditing({ onChange });
    fireEvent.changeText(getByTestId('scan-item-name'), 'Arroz integral');
    expect(onChange).toHaveBeenCalledWith('1', { name: 'Arroz integral' });
  });

  it('remove via onRemove, sem precisar entrar em edição', () => {
    const onRemove = jest.fn();
    const { getByTestId } = render(
      <ScanItemRow item={item} onChange={() => {}} onRemove={onRemove} />,
    );
    fireEvent.press(getByTestId('scan-item-remove'));
    expect(onRemove).toHaveBeenCalledWith('1');
  });

  it('editar campo macro para "1.5" chama onChange com valor decimal', () => {
    const onChange = jest.fn();
    const { getByTestId } = renderEditing({ onChange });
    fireEvent.changeText(getByTestId('scan-item-calories'), '1.5');
    expect(onChange).toHaveBeenCalledWith('1', { calories: 1.5 });
  });

  it('limpar campo macro chama onChange com 0 e mantém input exibindo ""', () => {
    const onChange = jest.fn();
    const { getByTestId } = renderEditing({ onChange });
    fireEvent.changeText(getByTestId('scan-item-calories'), '');
    expect(onChange).toHaveBeenCalledWith('1', { calories: 0 });
    expect(getByTestId('scan-item-calories').props.value).toBe('');
  });

  it('rótulos por extenso, sem abreviação de uma letra', () => {
    const { getByText, queryByText } = renderEditing();
    expect(getByText('Calorias (kcal)')).toBeTruthy();
    expect(getByText('Proteína (g)')).toBeTruthy();
    expect(getByText('Carboidratos (g)')).toBeTruthy();
    expect(getByText('Gordura (g)')).toBeTruthy();
    expect(getByText('Fibra (g)')).toBeTruthy();
    expect(queryByText('P')).toBeNull();
  });

  it('Editar abre o formulário com Fibra (g) e Concluir volta à leitura', () => {
    const onChange = jest.fn();
    const { getByText, getByTestId, queryByTestId } = renderEditing({
      item: { ...item, fiber: 3 },
      onChange,
    });
    expect(getByTestId('scan-item-fiber').props.value).toBe('3');
    fireEvent.changeText(getByTestId('scan-item-fiber'), '5');
    expect(onChange).toHaveBeenCalledWith('1', { fiber: 5 });
    fireEvent.press(getByText('Concluir'));
    expect(queryByTestId('scan-item-name')).toBeNull();
  });

  it('fibra apagada vira null (sem dado), não 0', () => {
    const onChange = jest.fn();
    const { getByTestId } = renderEditing({ item: { ...item, fiber: 3 }, onChange });
    fireEvent.changeText(getByTestId('scan-item-fiber'), '');
    expect(onChange).toHaveBeenCalledWith('1', { fiber: null });
  });

  it('fibra sem dado começa com o campo vazio, não "0"', () => {
    const { getByTestId } = renderEditing({ item: { ...item, fiber: null } });
    expect(getByTestId('scan-item-fiber').props.value).toBe('');
  });

  it('aceita vírgula decimal (teclado pt-BR)', () => {
    const onChange = jest.fn();
    const { getByTestId } = renderEditing({ onChange });
    fireEvent.changeText(getByTestId('scan-item-protein'), '2,5');
    expect(onChange).toHaveBeenCalledWith('1', { protein: 2.5 });
  });

  it('letras na fibra não apagam o valor existente', () => {
    const onChange = jest.fn();
    const { getByTestId } = renderEditing({ item: { ...item, fiber: 3 }, onChange });
    fireEvent.changeText(getByTestId('scan-item-fiber'), 'abc');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('item manual (sem nome) já abre em edição', () => {
    const { getByTestId } = render(
      <ScanItemRow item={{ ...item, name: '' }} onChange={() => {}} onRemove={() => {}} />,
    );
    expect(getByTestId('scan-item-name')).toBeTruthy();
  });

  it('mostra o aviso de estimativa incerta quando uncertain=true', () => {
    const { getByText, queryByText, rerender } = render(
      <ScanItemRow item={{ ...item, uncertain: true }} onChange={() => {}} onRemove={() => {}} />,
    );
    expect(getByText('Estimativa incerta — confira os valores')).toBeTruthy();
    rerender(<ScanItemRow item={item} onChange={() => {}} onRemove={() => {}} />);
    expect(queryByText('Estimativa incerta — confira os valores')).toBeNull();
  });
});

it('mostra o peso estimado e permite editar gramas', () => {
  const onChange = jest.fn();
  const { getByText, getByTestId } = render(
    <ScanItemRow item={{ ...item, weightGrams: 200 }} onChange={onChange} onRemove={() => {}} />,
  );
  expect(getByText('Peso estimado: 200 g')).toBeTruthy();
  fireEvent.press(getByText('Editar'));
  fireEvent.changeText(getByTestId('scan-item-weightGrams'), '100,5');
  expect(onChange).toHaveBeenCalledWith('1', { weightGrams: 100.5 });
});

it('resultado antigo sem peso informa a ausência, sem inventar 100 g', () => {
  const tree = render(<ScanItemRow item={item} onChange={() => {}} onRemove={() => {}} />);
  expect(tree.getByText('Peso não informado')).toBeTruthy();
  expect(tree.queryByText('Peso estimado: 100 g')).toBeNull();
});

it('peso apagado mostra erro e impede concluir a edição', () => {
  const onChange = jest.fn();
  const tree = renderEditing({ item: { ...item, weightGrams: 200 }, onChange });
  fireEvent.changeText(tree.getByTestId('scan-item-weightGrams'), '');
  expect(onChange).toHaveBeenCalledWith('1', { weightGrams: 0 });
  expect(tree.getByRole('alert')).toBeTruthy();
  fireEvent.press(tree.getByText('Concluir'));
  expect(tree.getByTestId('scan-item-weightGrams')).toBeTruthy();
});

it('calorias impossíveis mostram o erro no item, em leitura e em edição', () => {
  const absurd = { ...item, calories: 999999 };
  const { getByText, queryByText } = render(
    <ScanItemRow item={absurd} onChange={() => {}} onRemove={() => {}} />,
  );
  expect(queryByText(/999/)).toBeNull();
  expect(
    getByText(
      'Valores acima do possível para um alimento: até 5.000 kcal e 500 g de proteína, carboidratos ou gordura.',
    ),
  ).toBeTruthy();
});

describe('ScanItemRow — alimento duvidoso (05/11, S2)', () => {
  const pork = {
    ...item,
    id: 'p1',
    name: 'Carne suína grelhada',
    weightGrams: 180,
    calories: 420,
    protein: 38,
    carbs: 0,
    fat: 29,
    confidence: 0.45,
    valuesFrom: 'Carne suína grelhada',
    alternatives: [
      { name: 'Salmão grelhado', calories: 376, protein: 40, carbs: 0, fat: 24, fiber: 0 },
    ],
  };

  it('mostra as alternativas e o destaque; tocar escolhe', () => {
    const onChoose = jest.fn();
    const s = render(
      <ScanItemRow
        item={pork}
        onChange={() => {}}
        onRemove={() => {}}
        onChooseAlternative={onChoose}
      />,
    );
    expect(s.getByText('Qual alimento aparece na foto?')).toBeTruthy();
    fireEvent.press(s.getByRole('button', { name: 'Trocar para Salmão grelhado' }));
    expect(onChoose).toHaveBeenCalledWith('p1', 0);
  });

  it('sem alternativas: nem chips nem destaque', () => {
    const s = render(
      <ScanItemRow item={{ ...pork, alternatives: [] }} onChange={() => {}} onRemove={() => {}} />,
    );
    expect(s.queryByText('É outro alimento?')).toBeNull();
    expect(s.queryByText('Qual alimento aparece na foto?')).toBeNull();
  });

  it('nome trocado sem mexer nos valores → aviso de que os valores são do anterior', () => {
    const s = render(
      <ScanItemRow item={{ ...pork, name: 'Salmão' }} onChange={() => {}} onRemove={() => {}} />,
    );
    expect(s.getByText(/Os valores ainda são de "Carne suína grelhada"/)).toBeTruthy();
    s.rerender(
      <ScanItemRow
        item={{ ...pork, name: 'Salmão', valuesFrom: 'Salmão' }}
        onChange={() => {}}
        onRemove={() => {}}
      />,
    );
    expect(s.queryByText(/Os valores ainda são de/)).toBeNull();
  });

  it('ao entrar em edição, os campos mostram os valores atuais (depois de uma troca)', () => {
    const s = render(<ScanItemRow item={pork} onChange={() => {}} onRemove={() => {}} />);
    s.rerender(
      <ScanItemRow
        item={{ ...pork, name: 'Salmão grelhado', calories: 376 }}
        onChange={() => {}}
        onRemove={() => {}}
      />,
    );
    fireEvent.press(s.getByText('Editar'));
    expect(s.getByTestId('scan-item-calories').props.value).toBe('376');
  });
});

describe('ScanItemRow — ajuste de porção', () => {
  const withWeight = { ...item, weightGrams: 200, baseWeightGrams: 200 };

  it('toque no ajuste chama onChange com { weightGrams } só', () => {
    const onChange = jest.fn();
    const { getByText } = render(
      <ScanItemRow item={withWeight} onChange={onChange} onRemove={() => {}} />,
    );
    fireEvent.press(getByText('½'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('1', { weightGrams: 100 });
  });

  it('usa a medida caseira quando o item traz householdMeasure', () => {
    const { getByText } = render(
      <ScanItemRow
        item={{
          ...withWeight,
          weightGrams: 90,
          householdMeasure: { label: 'colher de servir', grams: 45 },
        }}
        onChange={() => {}}
        onRemove={() => {}}
      />,
    );
    expect(getByText('2 colheres de servir · 90 g')).toBeTruthy();
  });

  it('ajuste não aparece sem weightGrams', () => {
    const { queryByText } = render(
      <ScanItemRow item={item} onChange={() => {}} onRemove={() => {}} />,
    );
    expect(queryByText('1½')).toBeNull();
  });

  it('ajuste não aparece com valuesError', () => {
    const { queryByText } = render(
      <ScanItemRow
        item={{ ...withWeight, calories: 999999 }}
        onChange={() => {}}
        onRemove={() => {}}
      />,
    );
    expect(queryByText('1½')).toBeNull();
  });

  it('ajuste não aparece no modo de edição', () => {
    const { queryByText, getByText } = render(
      <ScanItemRow item={withWeight} onChange={() => {}} onRemove={() => {}} />,
    );
    fireEvent.press(getByText('Editar'));
    expect(queryByText('1½')).toBeNull();
  });

  it('item manual (sem peso da análise) não mostra atalhos de fração', () => {
    const { queryByText } = render(
      <ScanItemRow item={{ ...item, weightGrams: 100 }} onChange={() => {}} onRemove={() => {}} />,
    );
    expect(queryByText('½')).toBeNull();
    expect(queryByText('Quanto você comeu da estimativa?')).toBeNull();
  });

  it('peso estimado usa vírgula decimal', () => {
    const { getByText } = render(
      <ScanItemRow
        item={{ ...item, weightGrams: 112.5, baseWeightGrams: 112.5 }}
        onChange={() => {}}
        onRemove={() => {}}
      />,
    );
    expect(getByText('Peso estimado: 112,5 g')).toBeTruthy();
  });
});

describe('ScanItemRow — ordem e leitura do cartão', () => {
  const withWeight = { ...item, weightGrams: 90, baseWeightGrams: 90 };
  const alternatives = [
    { name: 'Filé de peixe', calories: 100, protein: 20, carbs: 0, fat: 2, fiber: 0 },
  ];

  it('com medida caseira não repete o peso fora da linha do ajuste', () => {
    const { queryByText, getByText } = render(
      <ScanItemRow
        item={{ ...withWeight, householdMeasure: { label: 'colher de servir', grams: 45 } }}
        onChange={() => {}}
        onRemove={() => {}}
      />,
    );
    expect(getByText('2 colheres de servir · 90 g')).toBeTruthy();
    expect(queryByText('Peso estimado: 90 g')).toBeNull();
  });

  it('sem medida caseira a linha de peso continua', () => {
    const { getByText } = render(
      <ScanItemRow item={{ ...item, weightGrams: 90 }} onChange={() => {}} onRemove={() => {}} />,
    );
    expect(getByText('Peso estimado: 90 g')).toBeTruthy();
  });

  it('com confiança baixa a pergunta do alimento vem antes do ajuste de porção', () => {
    const { toJSON } = render(
      <ScanItemRow
        item={{ ...withWeight, confidence: 0.5, alternatives }}
        onChange={() => {}}
        onRemove={() => {}}
      />,
    );
    const text = JSON.stringify(toJSON());
    expect(text.indexOf('Qual alimento aparece na foto?')).toBeGreaterThan(-1);
    expect(text.indexOf('Qual alimento aparece na foto?')).toBeLessThan(
      text.indexOf('Quanto você comeu da estimativa?'),
    );
  });

  it('com confiança alta "É outro alimento?" fica depois do ajuste', () => {
    const { toJSON } = render(
      <ScanItemRow
        item={{ ...withWeight, confidence: 0.9, alternatives }}
        onChange={() => {}}
        onRemove={() => {}}
      />,
    );
    const text = JSON.stringify(toJSON());
    expect(text.indexOf('É outro alimento?')).toBeGreaterThan(
      text.indexOf('Quanto você comeu da estimativa?'),
    );
  });

  it('selo de confiança só aparece abaixo de 85%', () => {
    const { queryByText, rerender } = render(
      <ScanItemRow item={{ ...item, confidence: 0.9 }} onChange={() => {}} onRemove={() => {}} />,
    );
    expect(queryByText('90% de confiança')).toBeNull();
    rerender(
      <ScanItemRow item={{ ...item, confidence: 0.84 }} onChange={() => {}} onRemove={() => {}} />,
    );
    expect(queryByText('84% de confiança')).toBeTruthy();
  });
});
