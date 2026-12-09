import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { PortionAdjuster, PORTION_FRACTIONS } from './PortionAdjuster';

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
    fireEvent.press(getByLabelText('Aumentar para 2½ colheres de servir, 112,5 gramas'));
    expect(onChangeWeight).toHaveBeenCalledWith(112.5);
    fireEvent.press(getByLabelText('Diminuir para 1½ colheres de servir, 67,5 gramas'));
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
    fireEvent.press(getByLabelText('Aumentar para 3½ colheres de servir, 157,5 gramas'));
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
    fireEvent.press(getByLabelText('Diminuir para 2½ colheres de servir, 112,5 gramas'));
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

  it('sem medida caseira mostra os 6 atalhos relativos ao peso da análise', () => {
    expect(PORTION_FRACTIONS).toEqual([0.5, 0.75, 1, 1.25, 1.5, 2]);
    const onChangeWeight = jest.fn();
    const { getByText, getAllByRole, getByRole } = render(
      <PortionAdjuster weightGrams={200} baseWeightGrams={200} onChangeWeight={onChangeWeight} />,
    );
    expect(getAllByRole('button')).toHaveLength(6);
    fireEvent.press(getByText('¾'));
    expect(onChangeWeight).toHaveBeenCalledWith(150);
    expect(getByRole('button', { name: /^1 /, selected: true })).toBeTruthy();
  });

  it('atalho segue o peso da análise, não o peso atual, e marca o selecionado', () => {
    const { getByRole } = render(
      <PortionAdjuster weightGrams={150} baseWeightGrams={200} onChangeWeight={() => {}} />,
    );
    expect(getByRole('button', { name: /¾/, selected: true })).toBeTruthy();
  });

  it('sem peso da análise usa o peso atual como base', () => {
    const onChangeWeight = jest.fn();
    const { getByText } = render(
      <PortionAdjuster weightGrams={100} baseWeightGrams={null} onChangeWeight={onChangeWeight} />,
    );
    fireEvent.press(getByText('2'));
    expect(onChangeWeight).toHaveBeenCalledWith(200);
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
