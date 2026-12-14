import { create } from 'zustand';
import { listBooks, recoverLibrary, type Book } from '@/repositories/library';

type LibraryState = { books: Book[]; loading: boolean; error: string; refresh(): Promise<void> };

export const useLibrary = create<LibraryState>(set => ({
  books: [],
  loading: true,
  error: '',
  async refresh() {
    try {
      await recoverLibrary();
      set({ books: await listBooks(), loading: false, error: '' });
    } catch (error) {
      set({ loading: false, error: String(error) });
    }
  },
}));
