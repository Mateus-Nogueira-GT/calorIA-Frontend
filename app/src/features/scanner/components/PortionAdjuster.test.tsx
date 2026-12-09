import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { PortionAdjuster, PORTION_CAPTION, PORTION_FRACTIONS } from './PortionAdjuster';

const colher = { label: 'colher de servir', grams: 45 };

describe('PortionAdjuster', () => {
  it('com medida caseira mostra quantidade, rótulo e gramas', () => {
    const { getByText } = render(
      <PortionAdjuster
        weightGrams={90}
        baseWeightGrams={90}
        householdMeasure={colher}
        onChangeWeight={() => {}}
      />,
    );
    expect(getByText('2 colheres de servir · 90 g')).toBeTruthy();
  });

  it('mais e menos andam meia medida', () => {
    const onChangeWeight = jest.fn();
    const { getByLabelText } = render(
      <PortionAdjuster
        weightGrams={90}
        baseWeightGrams={90}
        householdMeasure={colher}
        onChangeWeight={onChangeWeight}
      />,
    );
    fireEvent.press(getByLabelText('Aumentar para 2 e meia colheres de servir, 112,5 gramas'));
    expect(onChangeWeight).toHaveBeenCalledWith(112.5);
    fireEvent.press(getByLabelText('Diminuir para 1 e meia colheres de servir, 67,5 gramas'));
    expect(onChangeWeight).toHaveBeenCalledWith(67.5);
  });

  it('menos fica desabilitado em meia medida, sem chegar a zero', () => {
    const onChangeWeight = jest.fn();
    const { getByText, getByRole } = render(
      <PortionAdjuster
        weightGrams={22.5}
        baseWeightGrams={90}
        householdMeasure={colher}
        onChangeWeight={onChangeWeight}
      />,
    );
    expect(getByText('½ colher de servir · 22,5 g')).toBeTruthy();
    const minus = getByText('−');
    fireEvent.press(minus);
    expect(onChangeWeight).not.toHaveBeenCalled();
    expect(getByRole('button', { name: /Diminuir/ }).props.accessibilityState.disabled).toBe(true);
  });

  it('peso fora do múltiplo arredonda para a meia medida mais próxima antes de andar', () => {
    const onChangeWeight = jest.fn();
    const { getByLabelText } = render(
      <PortionAdjuster
        weightGrams={137}
        baseWeightGrams={137}
        householdMeasure={colher}
        onChangeWeight={onChangeWeight}
      />,
    );
    fireEvent.press(getByLabelText('Aumentar para 3 e meia colheres de servir, 157,5 gramas'));
    expect(onChangeWeight).toHaveBeenCalledWith(157.5);
  });

  it('menos a partir de peso fora do múltiplo parte da meia medida mais próxima', () => {
    const onChangeWeight = jest.fn();
    const { getByLabelText } = render(
      <PortionAdjuster
        weightGrams={137}
        baseWeightGrams={137}
        householdMeasure={colher}
        onChangeWeight={onChangeWeight}
      />,
    );
    fireEvent.press(getByLabelText('Diminuir para 2 e meia colheres de servir, 112,5 gramas'));
    expect(onChangeWeight).toHaveBeenCalledWith(112.5);
  });

  it('pluraliza a primeira palavra do rótulo', () => {
    const cases: [string, string][] = [
      ['concha', '2 conchas'],
      ['unidade média', '2 unidades médias'],
      ['porção', '2 porções'],
      ['filé', '2 filés'],
      ['colher de sopa', '2 colheres de sopa'],
      ['fatia média', '2 fatias médias'],
      ['pão', '2 pães'],
      ['pedaço pequeno', '2 pedaços pequenos'],
    ];
    for (const [label, expected] of cases) {
      const { getByText, unmount } = render(
        <PortionAdjuster
          weightGrams={20}
          baseWeightGrams={20}
          householdMeasure={{ label, grams: 10 }}
          onChangeWeight={() => {}}
        />,
      );
      expect(getByText(new RegExp(`^${expected}`))).toBeTruthy();
      unmount();
    }
  });

  it('medida caseira não passa de 5000 g: o mais fica desabilitado', () => {
    const onChangeWeight = jest.fn();
    const { getByText } = render(
      <PortionAdjuster
        weightGrams={4980}
        baseWeightGrams={4980}
        householdMeasure={{ label: 'porção', grams: 100 }}
        onChangeWeight={onChangeWeight}
      />,
    );
    fireEvent.press(getByText('+'));
    expect(onChangeWeight).not.toHaveBeenCalled();
  });

  it('sem medida caseira mostra os 4 atalhos relativos ao peso da análise', () => {
    expect(PORTION_FRACTIONS).toEqual([0.5, 1, 1.5, 2]);
    const onChangeWeight = jest.fn();
    const { getByText, getAllByRole, getByRole } = render(
      <PortionAdjuster weightGrams={200} baseWeightGrams={200} onChangeWeight={onChangeWeight} />,
    );
    expect(getAllByRole('button')).toHaveLength(4);
    fireEvent.press(getByText('1½'));
    expect(onChangeWeight).toHaveBeenCalledWith(300);
    expect(getByRole('button', { name: /^toda a estimativa/, selected: true })).toBeTruthy();
  });

  it('atalho segue o peso da análise, não o peso atual, e marca o selecionado', () => {
    const { getByRole } = render(
      <PortionAdjuster weightGrams={100} baseWeightGrams={200} onChangeWeight={() => {}} />,
    );
    expect(getByRole('button', { name: /^metade da estimativa/, selected: true })).toBeTruthy();
  });

  it('sem peso da análise não mostra atalhos de fração', () => {
    const { queryByText, queryAllByRole } = render(
      <PortionAdjuster weightGrams={100} baseWeightGrams={null} onChangeWeight={() => {}} />,
    );
    expect(queryAllByRole('button')).toHaveLength(0);
    expect(queryByText('½')).toBeNull();
    expect(queryByText(PORTION_CAPTION)).toBeNull();
  });

  it('sem peso da análise mas com medida caseira o passo continua funcionando', () => {
    const onChangeWeight = jest.fn();
    const { getByLabelText } = render(
      <PortionAdjuster
        weightGrams={90}
        baseWeightGrams={null}
        householdMeasure={colher}
        onChangeWeight={onChangeWeight}
      />,
    );
    fireEvent.press(getByLabelText(/^Aumentar/));
    expect(onChangeWeight).toHaveBeenCalledWith(112.5);
  });

  it('mostra a legenda que diz que "1" é a estimativa', () => {
    const { getByText } = render(
      <PortionAdjuster weightGrams={200} baseWeightGrams={200} onChangeWeight={() => {}} />,
    );
    expect(PORTION_CAPTION).toBe('Quanto você comeu da estimativa?');
    expect(getByText(PORTION_CAPTION)).toBeTruthy();
  });

  it('rótulos de acessibilidade dos atalhos usam palavras', () => {
    const { getByLabelText } = render(
      <PortionAdjuster weightGrams={200} baseWeightGrams={200} onChangeWeight={() => {}} />,
    );
    for (const [l, g] of [
      ['metade da estimativa', '100'],
      ['toda a estimativa', '200'],
      ['uma vez e meia a estimativa', '300'],
      ['o dobro da estimativa', '400'],
    ]) {
      expect(getByLabelText(`${l}, ${g} gramas`)).toBeTruthy();
    }
  });

  it('base de 2 g marca exatamente um atalho', () => {
    const { getAllByRole } = render(
      <PortionAdjuster weightGrams={2} baseWeightGrams={2} onChangeWeight={() => {}} />,
    );
    const selected = getAllByRole('button').filter((b) => b.props.accessibilityState?.selected);
    expect(selected).toHaveLength(1);
  });

  it('peso fora da grade de meias medidas ganha prefixo "≈ "', () => {
    const { getByText } = render(
      <PortionAdjuster
        weightGrams={80}
        baseWeightGrams={80}
        householdMeasure={colher}
        onChangeWeight={() => {}}
      />,
    );
    expect(getByText('≈ 2 colheres de servir · 80 g')).toBeTruthy();
  });

  it('peso na grade não tem prefixo', () => {
    const { queryByText } = render(
      <PortionAdjuster
        weightGrams={90}
        baseWeightGrams={90}
        householdMeasure={colher}
        onChangeWeight={() => {}}
      />,
    );
    expect(queryByText(/≈/)).toBeNull();
  });

  it('atalho que passaria de 5000 g fica desabilitado', () => {
    const onChangeWeight = jest.fn();
    const { getByText } = render(
      <PortionAdjuster weightGrams={3000} baseWeightGrams={3000} onChangeWeight={onChangeWeight} />,
    );
    fireEvent.press(getByText('2'));
    expect(onChangeWeight).not.toHaveBeenCalled();
    fireEvent.press(getByText('1½'));
    expect(onChangeWeight).toHaveBeenCalledWith(4500);
  });
});

describe('PortionAdjuster abaixo de ¼ da medida', () => {
  it('mostra "≈ ½" e o "+" vai para 1 medida, não para ½ de novo', () => {
    const onChangeWeight = jest.fn();
    const { getByText, getByLabelText } = render(
      <PortionAdjuster
        weightGrams={10}
        baseWeightGrams={10}
        householdMeasure={colher}
        onChangeWeight={onChangeWeight}
      />,
    );
    getByText('≈ ½ colher de servir · 10 g');
    fireEvent.press(getByLabelText('Aumentar para 1 colher de servir, 45 gramas'));
    expect(onChangeWeight).toHaveBeenCalledWith(45);
  });
});
