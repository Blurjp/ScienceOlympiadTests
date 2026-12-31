/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { OriginalPage } from '@/components/scioly/original-page';

const source = { file: 'f1', page: 2, pages: 3 };

test('stays closed until asked for, then pages through the test', () => {
  render(<OriginalPage source={source} />);
  expect(screen.queryByRole('img')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Show the original page/ }));
  expect(screen.getByRole('img', { name: 'Original test, page 2' })).toHaveAttribute(
    'src',
    '/api/drive-archive/page?file=f1&page=2'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  expect(screen.getByRole('img', { name: 'Original test, page 3' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
  expect(screen.queryByRole('img')).toBeNull();
});

test('a picture question opens by itself, on the image sheet when there is one', () => {
  const images = { file: 'img', pages: 4 };
  const { rerender } = render(<OriginalPage source={{ ...source, figure: true, images }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  expect(screen.getByRole('img', { name: 'Image sheet, page 2' })).toBeInTheDocument();
  // The next picture question keeps the place in the image sheet
  rerender(<OriginalPage source={{ ...source, page: 3, figure: true, images }} />);
  expect(screen.getByRole('img', { name: 'Image sheet, page 2' })).toBeInTheDocument();
  rerender(<OriginalPage source={{ ...source, page: 3, images }} />);
  expect(screen.getByRole('img', { name: 'Original test, page 3' })).toBeInTheDocument();
});

test('a page that fails can be asked for again', () => {
  render(<OriginalPage source={source} defaultOpen />);
  fireEvent.error(screen.getByRole('img'));
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.getByRole('img').getAttribute('src')).toContain('retry=1');
  fireEvent.load(screen.getByRole('img'));
  expect(screen.queryByText('Loading the page…')).toBeNull();
});
